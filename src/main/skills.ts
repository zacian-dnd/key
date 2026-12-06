// Skills: folders with a SKILL.md (name + description + instructions) that
// teach models how to do something. KEY keeps its own skill library and also
// shares the skills of other AI tools (Claude Code, Codex, shared .agents) with
// every model on the crew.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

import type { SkillInfo, SkillSource } from '../shared/skills.ts';
export type { SkillInfo, SkillSource };

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ParsedSkill {
  name: string;
  description: string;
  body: string;
}

const unquote = (v: string) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1).replace(/\\"/g, '"');
  return t;
};

/** Read the YAML front matter of a SKILL.md (just the simple keys skills use). */
export function parseSkillMd(text: string): ParsedSkill | { error: string } {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { error: 'SKILL.md needs front matter (--- name / description ---) at the top.' };
  const fields: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2];
    if (/^[|>][-+]?\s*$/.test(v)) {
      // block scalar: the indented lines that follow
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) block.push(lines[++i].trim());
      v = v.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ') : block.join('\n');
    }
    fields[kv[1].toLowerCase()] = unquote(v).trim();
  }
  if (!fields.name) return { error: 'SKILL.md front matter has no "name".' };
  if (!fields.description) return { error: 'SKILL.md front matter has no "description".' };
  return { name: fields.name, description: fields.description, body: m[2].trim() };
}

export function slugSkillName(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'skill'
  );
}

export function renderSkillMd(name: string, description: string, body: string): string {
  const desc = description.replace(/\s+/g, ' ').trim();
  return `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n${body.trim()}\n`;
}

/** Where other AI tools keep skills. Claude Code reads the `claude` ones itself; Codex the `codex` and `agents` ones. */
export function skillRoots(home: string, cwd: string | null): { source: SkillSource; dir: string; project: boolean }[] {
  const roots: { source: SkillSource; dir: string; project: boolean }[] = [
    { source: 'claude', dir: path.join(home, '.claude', 'skills'), project: false },
    { source: 'codex', dir: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'skills'), project: false },
    { source: 'agents', dir: path.join(home, '.agents', 'skills'), project: false },
  ];
  if (cwd) {
    roots.push(
      { source: 'claude', dir: path.join(cwd, '.claude', 'skills'), project: true },
      { source: 'codex', dir: path.join(cwd, '.codex', 'skills'), project: true },
      { source: 'agents', dir: path.join(cwd, '.agents', 'skills'), project: true },
    );
  }
  return roots;
}

/** Skill folders directly inside `dir` (each with a valid SKILL.md). */
export function readSkillsIn(dir: string, source: SkillSource, project: boolean): SkillInfo[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SkillInfo[] = [];
  for (const n of names.sort()) {
    if (n.startsWith('.')) continue;
    const sdir = path.join(dir, n);
    let text: string;
    try {
      if (!fs.statSync(sdir).isDirectory()) continue;
      text = fs.readFileSync(path.join(sdir, 'SKILL.md'), 'utf8');
    } catch {
      continue;
    }
    const p = parseSkillMd(text);
    if ('error' in p) continue;
    out.push({ name: p.name, description: p.description, source, project, dir: sdir, enabled: true, editable: source === 'key' });
  }
  return out;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);

/** Copy a skill folder (bounded: skills are small; dependencies and VCS data are skipped). */
function copySkillDir(src: string, dst: string, budget = { files: 800, bytes: 60 * 1024 * 1024 }): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copySkillDir(s, d, budget);
    else if (e.isFile()) {
      const size = fs.statSync(s).size;
      if (--budget.files < 0 || (budget.bytes -= size) < 0) throw new Error('This skill folder is too big (over 800 files or 60 MB).');
      fs.copyFileSync(s, d);
    }
    // symlinks are not followed: a skill must be self-contained
  }
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 60_000 }, (err) => (err ? reject(err) : resolve())));
}

/** KEY's own skill library: one folder per skill under `dir`. */
export class SkillLibrary {
  readonly dir: string;
  private pluginRoot: string;

  constructor(dir: string, pluginRoot: string) {
    this.dir = dir;
    this.pluginRoot = pluginRoot;
  }

  list(off: string[] = []): SkillInfo[] {
    return readSkillsIn(this.dir, 'key', false).map((s) => ({ ...s, enabled: !off.includes(s.name) }));
  }

  /** Library skills plus every skill other tools have, for the given project. */
  all(off: string[], cwd: string | null, home = os.homedir()): SkillInfo[] {
    const lib = this.list(off);
    const seen = new Set(lib.map((s) => s.name));
    const ext: SkillInfo[] = [];
    for (const r of skillRoots(home, cwd)) {
      for (const s of readSkillsIn(r.dir, r.source, r.project)) {
        const key = `${s.source}:${s.project}:${s.name}`;
        if (ext.some((x) => `${x.source}:${x.project}:${x.name}` === key)) continue;
        ext.push({ ...s, inLibrary: seen.has(s.name) });
      }
    }
    return [...lib, ...ext];
  }

  private pathOf(name: string): string {
    if (!SKILL_NAME.test(name)) throw new Error('Skill names use lowercase letters, numbers and dashes.');
    return path.join(this.dir, name);
  }

  read(name: string): string | null {
    try {
      return fs.readFileSync(path.join(this.pathOf(name), 'SKILL.md'), 'utf8');
    } catch {
      return null;
    }
  }

  /** Create or edit a skill. `previous` renames an existing one. */
  save(name: string, description: string, body: string, previous?: string): SkillInfo {
    name = slugSkillName(name);
    if (!description.trim()) throw new Error('Describe when the skill should be used — models decide from the description.');
    if (!body.trim()) throw new Error('Write the instructions for the skill.');
    const target = this.pathOf(name);
    if (previous && previous !== name) {
      if (fs.existsSync(target)) throw new Error(`There is already a skill called "${name}".`);
      fs.renameSync(this.pathOf(previous), target);
    } else if (!previous && fs.existsSync(target)) throw new Error(`There is already a skill called "${name}".`);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), renderSkillMd(name, description, body));
    return { name, description: description.trim(), source: 'key', project: false, dir: target, enabled: true, editable: true };
  }

  /** Save a whole SKILL.md as edited by the user (keeps the folder's other files). */
  saveRaw(name: string, text: string): SkillInfo {
    const p = parseSkillMd(text);
    if ('error' in p) throw new Error(p.error);
    const newName = slugSkillName(p.name);
    let dir = this.pathOf(name);
    if (newName !== name) {
      const target = this.pathOf(newName);
      if (fs.existsSync(target)) throw new Error(`There is already a skill called "${newName}".`);
      fs.renameSync(dir, target);
      dir = target;
    }
    fs.writeFileSync(path.join(dir, 'SKILL.md'), newName === p.name ? text : text.replace(/^(---[\s\S]*?\n)name:[^\n]*/, `$1name: ${newName}`));
    return { name: newName, description: p.description, source: 'key', project: false, dir, enabled: true, editable: true };
  }

  remove(name: string): void {
    fs.rmSync(this.pathOf(name), { recursive: true, force: true });
  }

  /** Copy a skill folder (with SKILL.md) into the library. */
  importDir(src: string, overwrite = false): SkillInfo {
    const text = fs.readFileSync(path.join(src, 'SKILL.md'), 'utf8');
    const p = parseSkillMd(text);
    if ('error' in p) throw new Error(`${path.basename(src)}: ${p.error}`);
    const name = slugSkillName(p.name);
    const dst = this.pathOf(name);
    if (fs.existsSync(dst)) {
      if (!overwrite) throw new Error(`You already have a skill called "${name}".`);
      fs.rmSync(dst, { recursive: true, force: true });
    }
    const tmp = `${dst}.importing`;
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      copySkillDir(src, tmp);
      fs.renameSync(tmp, dst);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    return { name, description: p.description, source: 'key', project: false, dir: dst, enabled: true, editable: true };
  }

  /**
   * Import from a path the user picked: a skill folder, a folder of skill
   * folders, or a .zip / .skill archive of either.
   */
  async importPath(src: string, overwrite = false): Promise<{ imported: SkillInfo[]; errors: string[] }> {
    const st = fs.statSync(src);
    if (st.isFile()) {
      if (!/\.(zip|skill)$/i.test(src)) return { imported: [], errors: ['Pick a skill folder, or a .zip / .skill file.'] };
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'key-skill-'));
      try {
        // bsdtar (macOS, Windows 10+) unpacks zips and refuses paths outside the target
        await run('tar', ['-xf', src, '-C', tmp]).catch(() => run('unzip', ['-q', src, '-d', tmp]));
        return this.importFound(tmp, overwrite);
      } catch (e) {
        return { imported: [], errors: [`Couldn't unpack ${path.basename(src)}: ${e instanceof Error ? e.message : e}`] };
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    return this.importFound(src, overwrite);
  }

  private importFound(root: string, overwrite: boolean): { imported: SkillInfo[]; errors: string[] } {
    const dirs = findSkillDirs(root);
    if (!dirs.length) return { imported: [], errors: ['No SKILL.md found there.'] };
    const imported: SkillInfo[] = [];
    const errors: string[] = [];
    for (const d of dirs) {
      try {
        imported.push(this.importDir(d, overwrite));
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    return { imported, errors };
  }

  /**
   * The Claude engine loads library skills natively as a local plugin ("key").
   * Skills the engine already sees on its own (same name in ~/.claude/skills or
   * the project's .claude/skills) are left out so they don't appear twice.
   * Returns the plugin folder, or null when there is nothing to load.
   */
  buildPlugin(off: string[], nativeNames: Set<string>): string | null {
    const skills = this.list(off).filter((s) => s.enabled && !nativeNames.has(s.name));
    const sig = skills.map((s) => `${s.name}:${mtimeDeep(s.dir)}`).join('|');
    const sigFile = path.join(this.pluginRoot, '.sig');
    if (!skills.length) return null;
    try {
      if (fs.readFileSync(sigFile, 'utf8') === sig) return this.pluginRoot;
    } catch {
      /* rebuild */
    }
    const tmp = `${this.pluginRoot}.tmp`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'key', version: '1.0.0', description: "Skills from KEY's skill library" }, null, 2),
    );
    for (const s of skills) copySkillDir(s.dir, path.join(tmp, 'skills', s.name));
    fs.writeFileSync(path.join(tmp, '.sig'), sig);
    fs.rmSync(this.pluginRoot, { recursive: true, force: true });
    fs.renameSync(tmp, this.pluginRoot);
    return this.pluginRoot;
  }
}

function mtimeDeep(dir: string): number {
  let max = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) max = Math.max(max, mtimeDeep(p));
      else max = Math.max(max, fs.statSync(p).mtimeMs);
    }
  } catch {
    /* gone */
  }
  return Math.round(max);
}

/** Skill folders at or under `root` (two levels deep is enough for archives and skill collections). */
export function findSkillDirs(root: string, depth = 3): string[] {
  if (fs.existsSync(path.join(root, 'SKILL.md'))) return [root];
  if (depth <= 0) return [];
  let out: string[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.has(e.name) && e.name !== '__MACOSX') out = out.concat(findSkillDirs(path.join(root, e.name), depth - 1));
  return out;
}

/** Which skill sources an engine reads by itself. */
export function nativeTo(engine: 'claude' | 'codex', s: Pick<SkillInfo, 'source'>): boolean {
  if (engine === 'claude') return s.source === 'claude';
  return s.source === 'codex' || s.source === 'agents';
}

/**
 * Skills the engine would not find on its own, as a short index for its
 * instructions: models read a skill's SKILL.md when a task matches it.
 * (Library skills reach the Claude engine natively, through the plugin.)
 */
export function skillsIndex(engine: 'claude' | 'codex', skills: SkillInfo[], max = 60): string {
  const native = new Set(skills.filter((s) => nativeTo(engine, s)).map((s) => s.name));
  const seen = new Set<string>();
  const list = skills.filter((s) => {
    if (!s.enabled || native.has(s.name) || seen.has(s.name)) return false;
    if (engine === 'claude' && s.source === 'key') return false; // loaded as the "key" plugin
    seen.add(s.name);
    return true;
  });
  if (!list.length) return '';
  const lines = list.slice(0, max).map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 240)} — ${path.join(s.dir, 'SKILL.md')}`);
  return [
    '# Skills',
    'These skills are available to you (from KEY’s skill library and other AI tools on this computer). A skill is a folder with a SKILL.md of instructions, sometimes with scripts or reference files next to it.',
    'When a task matches a skill’s description, read its SKILL.md completely before you start, then follow it.',
    ...lines,
    list.length > max ? `- … and ${list.length - max} more` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
