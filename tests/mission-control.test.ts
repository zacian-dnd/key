import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { classifyTask, route, tierOf, successRate } from '../src/shared/router.ts';
import type { CrewMember } from '../src/shared/crew.ts';
import { StatsStore } from '../src/main/stats.ts';
import { syncInstructions } from '../src/main/instructions.ts';
import { parseVerdict, pickReviewer } from '../src/main/review.ts';
import { localComplete } from '../src/main/compress.ts';
import { MissionLog } from '../src/main/mission.ts';

const crew: CrewMember[] = [
  { id: 'opus', provider: 'claude-plan', model: 'claude-opus-5-5', skills: 'Planning, architecture, reviews', enabled: true },
  { id: 'haiku', provider: 'claude-plan', model: 'claude-haiku-5-5', skills: 'Cheapest: Blender Python scripts, bulk edits', enabled: true },
  { id: 'gpt', provider: 'chatgpt', model: '', skills: 'Strong coder', enabled: true },
  { id: 'qwen', provider: 'local', model: 'qwen3-coder', skills: 'Free: tests, renames', enabled: true },
];

test('tasks are classified by their wording', () => {
  assert.equal(classifyTask('Plan the architecture for a plugin system'), 'plan');
  assert.equal(classifyTask('Fix the crash when saving, traceback attached'), 'debug');
  assert.equal(classifyTask('Write unit tests for the parser'), 'tests');
  assert.equal(classifyTask('Rename getUser to fetchUser everywhere'), 'refactor');
  assert.equal(classifyTask('Update the README'), 'docs');
  assert.equal(classifyTask('Scaffold a new Vite project'), 'boilerplate');
  assert.equal(classifyTask('Add a bouncing ball animation in Blender'), 'code');
  assert.equal(classifyTask('Update app.py so it prints v2'), 'code');
});

test('model tiers', () => {
  assert.equal(tierOf(crew[0]), 'strong');
  assert.equal(tierOf(crew[1]), 'cheap');
  assert.equal(tierOf(crew[2]), 'strong');
  assert.equal(tierOf(crew[3]), 'cheap');
  assert.equal(tierOf({ provider: 'deepseek', model: 'deepseek-v4-flash' }), 'cheap');
  assert.equal(tierOf({ provider: 'deepseek', model: 'deepseek-v4-pro' }), 'strong');
});

const base = { crew, usable: () => true, model: (m: CrewMember) => m.model, leftPct: () => undefined, record: () => undefined };

test('routing: strong for planning, cheap/local for tests, skills matter', () => {
  assert.equal(route('Plan the architecture of the sync engine', base)[0].member.id === 'opus' || route('Plan the architecture of the sync engine', base)[0].member.id === 'gpt', true);
  assert.equal(route('Write unit tests for utils.py', base)[0].member.id, 'qwen');
  assert.equal(route('Write a Blender Python script for a camera fly-through', base)[0].member.id, 'haiku');
});

test('routing learns from results and avoids models low on usage', () => {
  const bad = { runs: 6, ok: 1, fail: 5, rejected: 2 };
  const r = route('Write unit tests for utils.py', { ...base, record: (m) => (m.id === 'qwen' ? bad : undefined) });
  assert.notEqual(r[0].member.id, 'qwen');
  assert.ok(successRate(bad) < 0.4);
  const low = route('Write unit tests', { ...base, leftPct: (m) => (m.id === 'qwen' ? 5 : undefined) });
  assert.notEqual(low[0].member.id, 'qwen');
  assert.match(route('Write unit tests', base)[0].reason, /cheap model for tests/);
});

test('stats are recorded and persisted', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'key-stats-')), 'stats.json');
  const s = new StatsStore(f);
  const k = StatsStore.key('local', 'qwen3-coder');
  s.record(k, 'tests', 'ok');
  s.record(k, 'tests', 'fail');
  s.record(k, 'tests', 'rejected');
  assert.deepEqual(new StatsStore(f).get(k, 'tests'), { runs: 2, ok: 1, fail: 1, rejected: 1 });
});

test('reviewer: different model family preferred; verdicts parsed', () => {
  assert.equal(pickReviewer(crew, crew[0], () => true, null)?.id, 'gpt');
  assert.equal(pickReviewer(crew, crew[2], () => true, null)?.id, 'opus');
  assert.equal(pickReviewer(crew, crew[0], (m) => m.id !== 'gpt', null)?.id, 'qwen');
  assert.equal(pickReviewer(crew, crew[0], () => true, 'haiku')?.id, 'haiku');
  assert.equal(pickReviewer([crew[0]], crew[0], () => true, null), null);
  assert.deepEqual(parseVerdict('Looks good.\nVERDICT: APPROVE'), { approved: true, findings: 'Looks good.' });
  assert.equal(parseVerdict('- app.py: off by one\nVERDICT: CHANGES').approved, false);
  assert.equal(parseVerdict('no verdict line at all').approved, false);
  assert.equal(parseVerdict('**VERDICT: APPROVED**').approved, true);
});

test('instruction files stay in sync; conflicts are never overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-instr-'));
  const w = (n: string, t: string) => fs.writeFileSync(path.join(dir, n), t);
  const r = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8');
  w('CLAUDE.md', 'use pnpm');
  let res = syncInstructions(dir, undefined);
  assert.equal(res.action, 'synced');
  assert.deepEqual(res.written.sort(), ['AGENTS.md', 'GEMINI.md']);
  assert.equal(r('AGENTS.md'), 'use pnpm');
  // edit one file → it wins
  w('AGENTS.md', 'use pnpm\nrun make test');
  res = syncInstructions(dir, res.hash);
  assert.equal(res.source, 'AGENTS.md');
  assert.equal(r('CLAUDE.md'), 'use pnpm\nrun make test');
  // two different edits → conflict, nothing written
  const last = res.hash;
  w('CLAUDE.md', 'A');
  w('GEMINI.md', 'B');
  res = syncInstructions(dir, last);
  assert.equal(res.action, 'conflict');
  assert.equal(r('AGENTS.md'), 'use pnpm\nrun make test');
  // the user picks one
  res = syncInstructions(dir, last, 'GEMINI.md');
  assert.equal(r('CLAUDE.md'), 'B');
  assert.equal(r('AGENTS.md'), 'B');
});

test('local compression: summarises older log entries and briefs stay small', async () => {
  let seen = '';
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      seen = JSON.parse(b).messages[0].content;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ content: [{ type: 'text', text: '- Goal: Blender animation\n- Haiku wrote anim.py' }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const log = new MissionLog();
  log.add('USER', 'user', 'Build a Blender bouncing ball animation');
  for (let i = 0; i < 60; i++) log.add('Haiku', 'action', `Edit anim.py step ${i} ` + 'x'.repeat(150));
  const before = log.brief(100000).length;
  const r = await log.compress((p) => localComplete({ baseUrl: `http://127.0.0.1:${port}/v1/`, model: 'qwen3-coder' }, p));
  server.close();
  assert.ok(r && r.after < r.before);
  assert.match(seen, /Build a Blender bouncing ball/);
  const after = log.brief(100000);
  assert.match(after, /compressed locally[\s\S]*Haiku wrote anim.py[\s\S]*Recent activity/);
  assert.ok(after.length < before / 3, `${after.length} vs ${before}`);
  assert.match(log.full(), /step 0/); // the full log keeps everything
});

test('mission replay records timed events, skips noise, and lists newest first', async () => {
  const { MissionRecorder } = await import('../src/main/replay.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-rp-'));
  const rec = new MissionRecorder(dir);
  const id = rec.start('p1', 'Fix the login bug');
  rec.push({ kind: 'operator', text: 'Fix the login bug', source: 'desktop' });
  rec.push({ kind: 'spend', provider: 'deepseek', spent: 0.01 } as never); // skipped
  rec.push({ kind: 'status', state: 'running' });
  const sum = rec.finish('ok')!;
  assert.equal(sum.events, 2);
  assert.equal(sum.status, 'ok');
  const loaded = rec.load('p1', id)!;
  assert.deepEqual(loaded.frames.map((f) => f.e.kind), ['operator', 'status']);
  assert.equal(rec.list('p1')[0].id, id);
  assert.equal(rec.load('p1', '../../etc/passwd'), null);
});
