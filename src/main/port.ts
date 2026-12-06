// Bring projects over from other AI coding tools: find every folder the user
// has worked on with Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI
// or OpenCode, and (for Claude Code / Codex) the requests they made there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ForeignProject, PortTool } from '../shared/skills.ts';

export interface PastRequest {
  t: number;
  tool: PortTool;
  text: string;
}

interface Hit {
  tool: PortTool;
  path: string;
  lastUsed: number;
  sessions: number;
}

const MAX_FILES = 4000;

function readDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function mtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

/** First line of a file without reading all of it (session logs can be huge). */
function firstLine(file: string, max = 256 * 1024): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, 0);
    const s = buf.subarray(0, n).toString('utf8');
    const i = s.indexOf('\n');
    return i < 0 ? s : s.slice(0, i);
  } catch {
    return '';
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** The first `max` bytes' worth of complete lines. */
function headLines(file: string, max = 2 * 1024 * 1024): string[] {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, max));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (size > max) lines.pop(); // partial last line
    return lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function json(line: string): Record<string, any> | null {
  if (!line || line[0] !== '{') return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Claude Code

function claudeSessionFiles(home: string): string[] {
  const root = path.join(home, '.claude', 'projects');
  const out: string[] = [];
  for (const d of readDir(root)) {
    if (!d.isDirectory()) continue;
    for (const f of readDir(path.join(root, d.name))) {
      if (f.isFile() && f.name.endsWith('.jsonl')) out.push(path.join(root, d.name, f.name));
      if (out.length > MAX_FILES) return out;
    }
  }
  return out;
}

/** The folder a Claude Code session ran in (the first line that names one). */
function claudeSessionCwd(file: string): string | null {
  for (const line of headLines(file, 512 * 1024)) {
    const o = json(line);
    if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd;
  }
  return null;
}

function scanClaudeCode(home: string): Hit[] {
  const hits: Hit[] = [];
  for (const f of claudeSessionFiles(home)) {
    const cwd = claudeSessionCwd(f);
    if (cwd) hits.push({ tool: 'claude-code', path: cwd, lastUsed: mtime(f), sessions: 1 });
  }
  // Folders Claude Code was opened in, including ones without saved sessions
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    for (const p of Object.keys(cfg?.projects ?? {})) hits.push({ tool: 'claude-code', path: p, lastUsed: 0, sessions: 0 });
  } catch {
    /* not installed */
  }
  return hits;
}

// ---------------------------------------------------------------- Codex

function codexHome(home: string): string {
  return process.env.CODEX_HOME && home === os.homedir() ? process.env.CODEX_HOME : path.join(home, '.codex');
}

function codexSessionFiles(home: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const e of readDir(dir)) {
      if (out.length > MAX_FILES) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) out.push(p);
    }
  };
  walk(path.join(codexHome(home), 'sessions'), 0);
  walk(path.join(codexHome(home), 'archived_sessions'), 0);
  return out;
}

function codexSessionCwd(file: string): string | null {
  const o = json(firstLine(file));
  const cwd = o?.type === 'session_meta' ? o.payload?.cwd : null;
  return typeof cwd === 'string' && cwd ? cwd : null;
}

function scanCodex(home: string): Hit[] {
  const hits: Hit[] = [];
  for (const f of codexSessionFiles(home)) {
    const cwd = codexSessionCwd(f);
    if (cwd) hits.push({ tool: 'codex', path: cwd, lastUsed: mtime(f), sessions: 1 });
  }
  // Trusted projects in config.toml: [projects."/path"]
  try {
    const toml = fs.readFileSync(path.join(codexHome(home), 'config.toml'), 'utf8');
    for (const m of toml.matchAll(/^\[projects\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]/gm)) {
      const p = m[1] !== undefined ? m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"') : m[2];
      hits.push({ tool: 'codex', path: p, lastUsed: 0, sessions: 0 });
    }
  } catch {
    /* not installed */
  }
  return hits;
}

// ---------------------------------------------------------------- VS Code family

const EDITORS: { tool: PortTool; dir: string }[] = [
  { tool: 'cursor', dir: 'Cursor' },
  { tool: 'vscode', dir: 'Code' },
  { tool: 'vscode', dir: 'Code - Insiders' },
  { tool: 'windsurf', dir: 'Windsurf' },
  { tool: 'vscodium', dir: 'VSCodium' },
];

/** Where an editor keeps its per-user data on this OS. */
export function editorUserDir(home: string, app: string, platform = process.platform): string {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', app, 'User');
  if (platform === 'win32') return path.join(process.env.APPDATA && home === os.homedir() ? process.env.APPDATA : path.join(home, 'AppData', 'Roaming'), app, 'User');
  return path.join(process.env.XDG_CONFIG_HOME && home === os.homedir() ? process.env.XDG_CONFIG_HOME : path.join(home, '.config'), app, 'User');
}

function folderFromUri(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return null; // remote (ssh/wsl/container) folders can't be opened here
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

function scanEditors(home: string, platform = process.platform): Hit[] {
  const hits: Hit[] = [];
  for (const ed of EDITORS) {
    const ws = path.join(editorUserDir(home, ed.dir, platform), 'workspaceStorage');
    for (const d of readDir(ws)) {
      if (!d.isDirectory()) continue;
      const f = path.join(ws, d.name, 'workspace.json');
      try {
        const p = folderFromUri(JSON.parse(fs.readFileSync(f, 'utf8')).folder);
        // the storage folder is touched whenever the workspace is used
        if (p) hits.push({ tool: ed.tool, path: p, lastUsed: Math.max(mtime(path.join(ws, d.name)), mtime(path.join(ws, d.name, 'state.vscdb'))), sessions: 0 });
      } catch {
        /* not a folder workspace */
      }
    }
  }
  return hits;
}

// ---------------------------------------------------------------- Gemini CLI / OpenCode (best effort)

function scanGemini(home: string): Hit[] {
  const hits: Hit[] = [];
  const tmp = path.join(home, '.gemini', 'tmp');
  for (const d of readDir(tmp)) {
    if (!d.isDirectory()) continue;
    const marker = path.join(tmp, d.name, '.project_root');
    try {
      const p = fs.readFileSync(marker, 'utf8').trim();
      if (p) hits.push({ tool: 'gemini', path: p, lastUsed: mtime(path.join(tmp, d.name)), sessions: 0 });
    } catch {
      /* older layout: only a hash, no path */
    }
  }
  return hits;
}

function scanOpenCode(home: string): Hit[] {
  const hits: Hit[] = [];
  const dir = path.join(home, '.local', 'share', 'opencode', 'storage', 'project');
  for (const d of readDir(dir)) {
    if (!d.isFile() || !d.name.endsWith('.json')) continue;
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, d.name), 'utf8'));
      const p = o.worktree ?? o.path;
      if (typeof p === 'string' && p && p !== '/') hits.push({ tool: 'opencode', path: p, lastUsed: Number(o.time?.updated ?? o.time?.created) || mtime(path.join(dir, d.name)), sessions: 0 });
    } catch {
      /* skip */
    }
  }
  return hits;
}

// ---------------------------------------------------------------- scan

export interface ScanOptions {
  home?: string;
  platform?: NodeJS.Platform;
  /** Folders that are already KEY projects. */
  known?: string[];
  /** Folders never to offer (KEY's own mission worktrees, temp dirs). */
  exclude?: string[];
}

function norm(p: string): string {
  let r = path.resolve(p);
  if (r.length > 1) r = r.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function under(p: string, dir: string): boolean {
  const a = norm(p);
  const b = norm(dir);
  return a === b || a.startsWith(b + path.sep);
}

/** Every project folder other AI tools have been used in, most recent first. */
export function scanForeignProjects(o: ScanOptions = {}): ForeignProject[] {
  const home = o.home ?? os.homedir();
  const platform = o.platform ?? process.platform;
  const hits = [...scanClaudeCode(home), ...scanCodex(home), ...scanEditors(home, platform), ...scanGemini(home), ...scanOpenCode(home)];
  const known = new Set((o.known ?? []).map(norm));
  const exclude = [...(o.exclude ?? []), path.join(home, '.claude'), path.join(home, '.codex')];
  // scratch folders tools were opened in aren't projects (unless "home" itself is one, as in tests)
  if (!under(home, os.tmpdir())) exclude.push(os.tmpdir());
  const roots = new Set([norm(home), norm(path.parse(home).root), norm('/tmp'), norm('/private/tmp')]);
  const byPath = new Map<string, ForeignProject>();
  const ok = new Map<string, boolean>();
  for (const h of hits) {
    const p = norm(h.path);
    if (!ok.has(p)) {
      let good = !roots.has(p) && !exclude.some((x) => under(p, x));
      if (good) {
        try {
          good = fs.statSync(p).isDirectory();
        } catch {
          good = false; // deleted or on another machine
        }
      }
      ok.set(p, good);
    }
    if (!ok.get(p)) continue;
    let fp = byPath.get(p);
    if (!fp) {
      fp = { path: p, name: path.basename(p), tools: [], lastUsed: 0, sessions: 0, inKey: known.has(p) };
      byPath.set(p, fp);
    }
    let t = fp.tools.find((x) => x.tool === h.tool);
    if (!t) fp.tools.push((t = { tool: h.tool, sessions: 0, lastUsed: 0 }));
    t.sessions += h.sessions;
    t.lastUsed = Math.max(t.lastUsed, h.lastUsed);
    fp.sessions += h.sessions;
    fp.lastUsed = Math.max(fp.lastUsed, h.lastUsed);
  }
  // A project the user opened only in an editor that's also a subfolder of a
  // bigger project stays: people do keep separate projects inside a monorepo.
  return [...byPath.values()].sort((a, b) => Number(a.inKey) - Number(b.inKey) || b.lastUsed - a.lastUsed || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- past requests

/** Text the tools put in the user's turn that the user didn't type. */
function isNoise(t: string): boolean {
  const s = t.trimStart();
  return (
    !s ||
    s.startsWith('<command-') ||
    s.startsWith('<local-command') ||
    s.startsWith('<environment_context>') ||
    s.startsWith('<user_instructions>') ||
    s.startsWith('<system-reminder>') ||
    s.startsWith('# AGENTS.md instructions') ||
    s.startsWith('Caveat: The messages below') ||
    s.startsWith('[Request interrupted') ||
    s.startsWith('This session is being continued from a previous conversation')
  );
}

function clip(t: string, n = 500): string {
  const s = t.replace(/\s+\n/g, '\n').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  // tool results come back as "user" turns too: only typed text counts
  if (content.some((b) => b?.type === 'tool_result')) return '';
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string' && !isNoise(b.text))
    .map((b) => b.text)
    .join('\n');
}

function claudeRequests(file: string): PastRequest[] {
  const out: PastRequest[] = [];
  for (const line of headLines(file)) {
    const o = json(line);
    if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || o.message?.role !== 'user') continue;
    const text = textOf(o.message.content);
    if (isNoise(text)) continue;
    out.push({ t: Date.parse(o.timestamp) || mtime(file), tool: 'claude-code', text: clip(text) });
  }
  return out;
}

function codexRequests(file: string): PastRequest[] {
  const out: PastRequest[] = [];
  for (const line of headLines(file)) {
    const o = json(line);
    // event_msg/user_message is exactly what the user typed
    if (o?.type !== 'event_msg' || o.payload?.type !== 'user_message') continue;
    const text = String(o.payload.message ?? '');
    if (isNoise(text)) continue;
    out.push({ t: Date.parse(o.timestamp) || mtime(file), tool: 'codex', text: clip(text) });
  }
  return out;
}

/** The most recent requests the user made in this folder with Claude Code and Codex. */
export function pastRequests(folder: string, o: { home?: string; max?: number } = {}): PastRequest[] {
  const home = o.home ?? os.homedir();
  const target = norm(folder);
  const files: { f: string; tool: 'claude-code' | 'codex'; m: number }[] = [];
  for (const f of claudeSessionFiles(home)) {
    const cwd = claudeSessionCwd(f);
    if (cwd && norm(cwd) === target) files.push({ f, tool: 'claude-code', m: mtime(f) });
  }
  for (const f of codexSessionFiles(home)) {
    const cwd = codexSessionCwd(f);
    if (cwd && norm(cwd) === target) files.push({ f, tool: 'codex', m: mtime(f) });
  }
  files.sort((a, b) => b.m - a.m);
  const reqs: PastRequest[] = [];
  for (const x of files.slice(0, 30)) reqs.push(...(x.tool === 'claude-code' ? claudeRequests(x.f) : codexRequests(x.f)));
  const seen = new Set<string>();
  const unique = reqs
    .sort((a, b) => b.t - a.t)
    .filter((r) => {
      const k = r.text.slice(0, 200);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return unique.slice(0, o.max ?? 15).reverse();
}

// ---------------------------------------------------------------- earlier-work notes

/**
 * A project's earlier work in other tools, kept by KEY so models know what was
 * already done there: `<dataDir>/<projectId>.json`.
 */
export class PriorWork {
  private dir: string;
  private cache = new Map<string, PastRequest[]>();

  constructor(dir: string) {
    this.dir = dir;
  }

  private file(projectId: string): string {
    return path.join(this.dir, `${projectId.replace(/[^\w-]/g, '_')}.json`);
  }

  get(projectId: string): PastRequest[] {
    let r = this.cache.get(projectId);
    if (!r) {
      try {
        r = JSON.parse(fs.readFileSync(this.file(projectId), 'utf8'));
      } catch {
        r = [];
      }
      if (!Array.isArray(r)) r = [];
      this.cache.set(projectId, r);
    }
    return r;
  }

  set(projectId: string, reqs: PastRequest[]): void {
    this.cache.set(projectId, reqs);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(projectId), JSON.stringify(reqs, null, 1));
  }

  remove(projectId: string): void {
    this.cache.delete(projectId);
    fs.rmSync(this.file(projectId), { force: true });
  }

  /** A short section for the models' instructions ('' when there's nothing). */
  brief(projectId: string, max = 4000): string {
    const reqs = this.get(projectId);
    if (!reqs.length) return '';
    const label: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };
    const lines: string[] = [];
    let used = 0;
    for (const r of [...reqs].reverse()) {
      const l = `- ${new Date(r.t).toISOString().slice(0, 10)} (${label[r.tool] ?? r.tool}): ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`;
      if (used + l.length > max) break;
      used += l.length;
      lines.unshift(l);
    }
    return [
      '# Earlier work in this project',
      'Before KEY, the user worked on this project with other AI coding tools. Their most recent requests there, oldest first (context only — the project files show what was actually done):',
      ...lines,
    ].join('\n');
  }
}
