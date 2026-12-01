import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMission,
  checkpoints,
  commitAll,
  discardMission,
  forkWorkspace,
  git,
  initRepo,
  mergeFork,
  missionDiff,
  repoStatus,
  rollback,
  startMission,
} from '../src/main/checkpoints.ts';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'key-cp-'));
}

async function project(): Promise<string> {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'app.py'), 'print("v1")\n');
  await initRepo(dir);
  return dir;
}

test('initRepo turns a plain folder into a repo with a first checkpoint', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  assert.equal((await repoStatus(dir)).isRepo, false);
  await initRepo(dir);
  const st = await repoStatus(dir);
  assert.equal(st.isRepo && st.hasCommits, true);
  assert.ok(fs.existsSync(path.join(dir, '.gitignore')));
});

test('a mission works on its own branch; the user folder is untouched until applied', async () => {
  const repo = await project();
  const wts = tmp();
  const ws = await startMission(repo, wts, 'm1', 'Add dark mode!');
  assert.match(ws.branch, /^key\/m1-add-dark-mode$/);
  fs.writeFileSync(path.join(ws.path, 'app.py'), 'print("v2")\n');
  const c1 = await commitAll(ws, 'Edit app.py', 'Claude Haiku 5.5');
  assert.ok(c1);
  assert.equal(await commitAll(ws, 'nothing', 'x'), null); // no empty commits
  fs.writeFileSync(path.join(ws.path, 'theme.py'), 'DARK = True\n');
  await commitAll(ws, 'Write theme.py', 'GPT');
  const cps = await checkpoints(ws);
  assert.deepEqual(cps.map((c) => [c.author, c.message]), [
    ['KEY · Claude Haiku 5.5', 'Edit app.py'],
    ['KEY · GPT', 'Write theme.py'],
  ]);
  assert.equal(fs.readFileSync(path.join(repo, 'app.py'), 'utf8'), 'print("v1")\n'); // not applied yet
  const d = await missionDiff(ws);
  assert.deepEqual(d.files.sort(), ['app.py', 'theme.py']);
  assert.match(d.diff, /\+print\("v2"\)/);

  // roll back the second step
  await rollback(ws, cps[0].sha);
  assert.equal(fs.existsSync(path.join(ws.path, 'theme.py')), false);
  assert.equal((await checkpoints(ws)).length, 1);

  // apply
  const r = await applyMission(ws, 'Add dark mode');
  assert.equal(r.ok, true, r.message);
  assert.equal(fs.readFileSync(path.join(repo, 'app.py'), 'utf8'), 'print("v2")\n');
});

test('applying keeps uncommitted user changes (autostash) and reports real conflicts', async () => {
  const repo = await project();
  fs.writeFileSync(path.join(repo, 'notes.md'), 'user notes\n'); // untracked user file
  const ws = await startMission(repo, tmp(), 'm2', 'edit');
  fs.writeFileSync(path.join(ws.path, 'app.py'), 'print("agent")\n');
  await commitAll(ws, 'agent edit', 'Opus');
  // the user edits the same line in their folder and commits it
  fs.writeFileSync(path.join(repo, 'app.py'), 'print("user")\n');
  await git(repo, ['-c', 'user.name=u', '-c', 'user.email=u@x', 'commit', '-qam', 'user edit']);
  const r = await applyMission(ws, 'edit');
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflicts, ['app.py']);
  assert.equal(fs.readFileSync(path.join(repo, 'app.py'), 'utf8'), 'print("user")\n'); // merge aborted cleanly
  assert.equal(fs.readFileSync(path.join(repo, 'notes.md'), 'utf8'), 'user notes\n');
});

test('discard removes the worktree and branch (and stray worker worktrees)', async () => {
  const repo = await project();
  const ws = await startMission(repo, tmp(), 'm3', 'try');
  const stray = await forkWorkspace(ws, 'interrupted-worker');
  fs.writeFileSync(path.join(ws.path, 'x.txt'), 'x');
  await commitAll(ws, 'x', 'A');
  await discardMission(ws);
  assert.equal(fs.existsSync(ws.path), false);
  assert.equal(fs.existsSync(stray.path), false);
  const branches = (await git(repo, ['branch', '--list', 'key/*'])).out;
  assert.equal(branches.trim(), '');
});

test('parallel workers get their own worktrees and merge back; conflicts are reported', async () => {
  const repo = await project();
  const ws = await startMission(repo, tmp(), 'm4', 'parallel');
  const a = await forkWorkspace(ws, 'haiku-tests');
  const b = await forkWorkspace(ws, 'gpt-docs');
  fs.writeFileSync(path.join(a.path, 'test_app.py'), 'def test(): pass\n');
  await commitAll(a, 'tests', 'Haiku');
  fs.writeFileSync(path.join(b.path, 'README.md'), '# docs\n');
  await commitAll(b, 'docs', 'GPT');
  assert.deepEqual(await mergeFork(ws, a, 'Haiku'), { ok: true, conflicts: [] });
  assert.deepEqual(await mergeFork(ws, b, 'GPT'), { ok: true, conflicts: [] });
  assert.ok(fs.existsSync(path.join(ws.path, 'test_app.py')) && fs.existsSync(path.join(ws.path, 'README.md')));

  const c = await forkWorkspace(ws, 'clash');
  fs.writeFileSync(path.join(c.path, 'app.py'), 'print("worker")\n');
  await commitAll(c, 'worker edit', 'W');
  fs.writeFileSync(path.join(ws.path, 'app.py'), 'print("lead")\n');
  await commitAll(ws, 'lead edit', 'L');
  const m = await mergeFork(ws, c, 'W');
  assert.equal(m.ok, false);
  assert.deepEqual(m.conflicts, ['app.py']);
  assert.equal(fs.readFileSync(path.join(ws.path, 'app.py'), 'utf8'), 'print("lead")\n');
});

test('uncommitted work is carried into the mission and applied back as a patch', async () => {
  const repo = await project();
  fs.writeFileSync(path.join(repo, 'app.py'), 'print("wip")\n'); // user's uncommitted edit
  fs.writeFileSync(path.join(repo, 'draft.md'), 'idea\n'); // untracked
  fs.writeFileSync(path.join(repo, '.gitignore'), fs.readFileSync(path.join(repo, '.gitignore'), 'utf8') + '.env\n');
  await git(repo, ['-c', 'user.name=u', '-c', 'user.email=u@x', 'commit', '-qam', 'ignore env']);
  fs.writeFileSync(path.join(repo, '.env'), 'SECRET=1\n');
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), '');

  const ws = await startMission(repo, tmp(), 'm5', 'carry');
  // agents see the folder as it is now
  assert.equal(fs.readFileSync(path.join(ws.path, 'app.py'), 'utf8'), 'print("wip")\n');
  assert.equal(fs.readFileSync(path.join(ws.path, 'draft.md'), 'utf8'), 'idea\n');
  assert.equal(fs.readFileSync(path.join(ws.path, '.env'), 'utf8'), 'SECRET=1\n');
  assert.ok(fs.existsSync(path.join(ws.path, 'node_modules', 'dep', 'index.js')));
  // …but the snapshot is the base, so the mission diff is only the agents' work
  fs.writeFileSync(path.join(ws.path, 'new.py'), 'x = 1\n');
  await commitAll(ws, 'add new.py', 'Haiku');
  const d = await missionDiff(ws);
  assert.deepEqual(d.files, ['new.py']); // no node_modules, no .env, no snapshot files

  const r = await applyMission(ws, 'carry');
  assert.equal(r.ok, true, r.message);
  assert.equal(r.merged, false);
  assert.equal(fs.readFileSync(path.join(repo, 'new.py'), 'utf8'), 'x = 1\n');
  assert.equal(fs.readFileSync(path.join(repo, 'app.py'), 'utf8'), 'print("wip")\n'); // the user's edit is untouched
});
