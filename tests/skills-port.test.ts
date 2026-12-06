import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { findSkillDirs, parseSkillMd, SkillLibrary, skillsIndex } from '../src/main/skills.ts';
import { editorUserDir, pastRequests, PriorWork, scanForeignProjects } from '../src/main/port.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};
const skillMd = (name: string, desc: string, body = 'Do the thing.') => `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}\n`;

test('parseSkillMd reads front matter, quoted and folded values', () => {
  assert.deepEqual(parseSkillMd(skillMd('pdf', 'Read PDFs')), { name: 'pdf', description: 'Read PDFs', body: 'Do the thing.' });
  const folded = parseSkillMd('---\nname: "x-y"\ndescription: >\n  first line\n  second line\nlicense: MIT\n---\nBody');
  assert.ok(!('error' in folded));
  assert.equal((folded as { description: string }).description, 'first line second line');
  assert.ok('error' in parseSkillMd('no front matter'));
  assert.ok('error' in parseSkillMd('---\nname: a\n---\nbody'));
});

test('library: create, edit raw, rename, import, list, delete', async () => {
  const root = tmp('key-skills-');
  const lib = new SkillLibrary(path.join(root, 'skills'), path.join(root, 'plugin'));
  const s = lib.save('Release Notes!', 'Draft release notes', 'Steps…');
  assert.equal(s.name, 'release-notes');
  assert.throws(() => lib.save('release-notes', 'dup', 'x'), /already/);
  assert.throws(() => lib.save('empty', '', 'x'), /Describe/);
  // a file next to SKILL.md survives a raw edit + rename
  write(path.join(s.dir, 'scripts', 'run.sh'), 'echo hi');
  const raw = lib.read('release-notes')!.replace('name: release-notes', 'name: changelog');
  const r = lib.saveRaw('release-notes', raw);
  assert.equal(r.name, 'changelog');
  assert.ok(fs.existsSync(path.join(root, 'skills', 'changelog', 'scripts', 'run.sh')));
  assert.equal(lib.read('release-notes'), null);

  // import a folder of skills (with junk next to it)
  const src = tmp('key-skill-src-');
  write(path.join(src, 'a', 'SKILL.md'), skillMd('alpha', 'A skill'));
  write(path.join(src, 'a', 'node_modules', 'big.js'), 'x');
  write(path.join(src, 'b', 'SKILL.md'), skillMd('beta', 'B skill'));
  write(path.join(src, 'c', 'README.md'), 'not a skill');
  assert.equal(findSkillDirs(src).length, 2);
  const res = await lib.importPath(src);
  assert.deepEqual(res.imported.map((x) => x.name).sort(), ['alpha', 'beta']);
  assert.ok(!fs.existsSync(path.join(root, 'skills', 'alpha', 'node_modules')));
  assert.match((await lib.importPath(path.join(src, 'a'))).errors[0], /already/);

  // and a zip (system tar / unzip)
  const zipDir = tmp('key-skill-zip-');
  write(path.join(zipDir, 'gamma', 'SKILL.md'), skillMd('gamma', 'G skill'));
  const zip = path.join(zipDir, 'gamma.zip');
  let zipped = true;
  try {
    execFileSync('zip', ['-qr', zip, 'gamma'], { cwd: zipDir });
  } catch {
    zipped = false; // no zip tool on this machine
  }
  if (zipped) assert.deepEqual((await lib.importPath(zip)).imported.map((x) => x.name), ['gamma']);

  assert.deepEqual(
    lib.list(['beta']).map((x) => [x.name, x.enabled]),
    [['alpha', true], ['beta', false], ['changelog', true], ...(zipped ? [['gamma', true]] : [])],
  );
  lib.remove('alpha');
  assert.ok(!lib.list().some((x) => x.name === 'alpha'));
  assert.throws(() => lib.remove('../etc'), /lowercase/);
});

test('every engine gets the skills it would not find by itself', () => {
  const root = tmp('key-skills-eng-');
  const home = path.join(root, 'home');
  const proj = path.join(root, 'proj');
  const lib = new SkillLibrary(path.join(root, 'skills'), path.join(root, 'plugin'));
  lib.save('house-style', 'Our house style', 'Use tabs.');
  lib.save('pdf', 'KEY copy of pdf', 'x');
  write(path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md'), skillMd('pdf', 'Claude Code pdf'));
  write(path.join(home, '.codex', 'skills', 'sql', 'SKILL.md'), skillMd('sql', 'Codex sql'));
  write(path.join(proj, '.claude', 'skills', 'deploy', 'SKILL.md'), skillMd('deploy', 'Project deploy'));
  const prevCodexHome = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  try {
    const all = lib.all([], proj, home);
    assert.deepEqual(all.map((s) => `${s.source}:${s.name}`).sort(), ['claude:deploy', 'claude:pdf', 'codex:sql', 'key:house-style', 'key:pdf']);
    assert.ok(all.find((s) => s.source === 'claude' && s.name === 'pdf')!.inLibrary);

    // Codex: library + Claude Code skills, but not its own
    const cx = skillsIndex('codex', all);
    assert.match(cx, /house-style/);
    assert.match(cx, /deploy: Project deploy/);
    assert.match(cx, /pdf: KEY copy of pdf/); // first one wins
    assert.doesNotMatch(cx, /sql/);

    // Claude: only Codex's (library comes as a plugin, minus names it already has)
    const cl = skillsIndex('claude', all);
    assert.match(cl, /sql: Codex sql/);
    assert.doesNotMatch(cl, /house-style|deploy/);
    const plugin = lib.buildPlugin([], new Set(['pdf', 'deploy']))!;
    assert.deepEqual(fs.readdirSync(path.join(plugin, 'skills')), ['house-style']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'key');
    assert.equal(lib.buildPlugin(['house-style', 'pdf'], new Set()), null);

    // switched off = not offered
    assert.doesNotMatch(skillsIndex('codex', lib.all(['house-style'], proj, home)), /house-style/);
  } finally {
    if (prevCodexHome !== undefined) process.env.CODEX_HOME = prevCodexHome;
  }
});

test('scan finds projects from Claude Code, Codex, Cursor and VS Code', () => {
  const root = tmp('key-port-');
  const home = path.join(root, 'home');
  const p1 = path.join(root, 'code', 'api');
  const p2 = path.join(root, 'code', 'cli');
  const p3 = path.join(root, 'code', 'site');
  const gone = path.join(root, 'code', 'deleted');
  for (const p of [p1, p2, p3]) fs.mkdirSync(p, { recursive: true });

  // Claude Code: a session in p1 (meta lines first, cwd later) + ~/.claude.json
  write(
    path.join(home, '.claude', 'projects', '-code-api', 's1.jsonl'),
    [
      JSON.stringify({ type: 'queue-operation' }),
      JSON.stringify({ type: 'user', cwd: p1, isMeta: true, message: { role: 'user', content: '<command-name>/clear</command-name>' }, timestamp: '2026-11-01T10:00:00Z' }),
      JSON.stringify({ type: 'user', cwd: p1, message: { role: 'user', content: 'Add rate limiting to the API' }, timestamp: '2026-11-01T10:01:00Z' }),
      JSON.stringify({ type: 'assistant', cwd: p1, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
      JSON.stringify({ type: 'user', cwd: p1, message: { role: 'user', content: [{ type: 'tool_result', content: 'done' }] }, timestamp: '2026-11-01T10:02:00Z' }),
      JSON.stringify({ type: 'user', cwd: p1, message: { role: 'user', content: [{ type: 'text', text: 'Now write tests for it' }] }, timestamp: '2026-11-01T10:05:00Z' }),
    ].join('\n'),
  );
  write(path.join(home, '.claude.json'), JSON.stringify({ projects: { [p3]: {}, [gone]: {}, [home]: {} } }));

  // Codex: a rollout in p2
  write(
    path.join(home, '.codex', 'sessions', '2026', '11', '02', 'rollout-2026-11-02T09-00-00-abc.jsonl'),
    [
      JSON.stringify({ type: 'session_meta', payload: { cwd: p2, id: 'abc' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…</environment_context>' }] } }),
      JSON.stringify({ timestamp: '2026-11-02T09:00:05Z', type: 'event_msg', payload: { type: 'user_message', message: 'Make the CLI print --version' } }),
    ].join('\n'),
  );
  write(path.join(home, '.codex', 'config.toml'), `model = "gpt-5"\n[projects."${p1}"]\ntrust_level = "trusted"\n`);

  // Cursor + VS Code (linux layout), one remote workspace that must be ignored
  const cursor = path.join(editorUserDir(home, 'Cursor', 'linux'), 'workspaceStorage');
  write(path.join(cursor, 'h1', 'workspace.json'), JSON.stringify({ folder: `file://${p1}` }));
  write(path.join(cursor, 'h2', 'workspace.json'), JSON.stringify({ folder: 'vscode-remote://ssh-remote+box/srv/app' }));
  write(path.join(editorUserDir(home, 'Code', 'linux'), 'workspaceStorage', 'h3', 'workspace.json'), JSON.stringify({ folder: `file://${p3}` }));

  const found = scanForeignProjects({ home, platform: 'linux', known: [p3] });
  const byName = Object.fromEntries(found.map((p) => [p.name, p]));
  assert.deepEqual(Object.keys(byName).sort(), ['api', 'cli', 'site']);
  assert.deepEqual(byName.api.tools.map((t) => t.tool).sort(), ['claude-code', 'codex', 'cursor']);
  assert.equal(byName.api.sessions, 1);
  assert.equal(byName.cli.tools[0].tool, 'codex');
  assert.equal(byName.site.inKey, true);
  assert.equal(found[found.length - 1].name, 'site'); // already-in-KEY last

  // the requests typed there, oldest first, without tool noise
  assert.deepEqual(
    pastRequests(p1, { home }).map((r) => r.text),
    ['Add rate limiting to the API', 'Now write tests for it'],
  );
  assert.deepEqual(
    pastRequests(p2, { home }).map((r) => [r.tool, r.text]),
    [['codex', 'Make the CLI print --version']],
  );

  // kept per project and briefed to the crew
  const pw = new PriorWork(path.join(root, 'prior'));
  pw.set('p_1', pastRequests(p1, { home }));
  assert.match(new PriorWork(path.join(root, 'prior')).brief('p_1'), /Earlier work[\s\S]*Claude Code\): Add rate limiting/);
  pw.remove('p_1');
  assert.equal(pw.brief('p_1'), '');
});
