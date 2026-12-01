import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyFailure,
  isAvailable,
  memberName,
  memberSettings,
  pickMember,
  sanitizeCrew,
  usageText,
  type CrewMember,
} from '../src/shared/crew.ts';
import { MissionLog, sharedInstructions } from '../src/main/mission.ts';
import { parseClaudeRateLimit, parseClaudeUsage, parseCodexRateLimits } from '../src/main/env.ts';

const crew: CrewMember[] = [
  { id: 'a', provider: 'claude-plan', model: 'claude-opus-5-5', skills: 'planning', enabled: true },
  { id: 'b', provider: 'chatgpt', model: '', skills: 'coding', enabled: true },
  { id: 'c', provider: 'claude-plan', model: 'claude-haiku-5-5', skills: 'cheap', enabled: true },
  { id: 'd', provider: 'local', model: 'qwen3-coder', skills: 'free', enabled: false },
];

test('pickMember prefers the advisor, then follows crew order, skipping exhausted/tried/disabled', () => {
  const all = () => true;
  assert.equal(pickMember(crew, all, { preferId: 'c' })?.id, 'c');
  assert.equal(pickMember(crew, all)?.id, 'a');
  assert.equal(pickMember(crew, (m) => m.provider !== 'claude-plan', { preferId: 'a' })?.id, 'b');
  assert.equal(pickMember(crew, all, { skip: new Set(['a', 'b']) })?.id, 'c');
  assert.equal(pickMember(crew, all, { skip: new Set(['a', 'b', 'c']) }), null); // d is disabled
});

test('memberSettings applies the member model to the right provider field', () => {
  const base = { provider: 'anthropic', model: 'claude-opus-5-5', openaiModel: '', deepseekModel: 'deepseek-v4-pro', localModel: 'x' } as never;
  assert.equal(memberSettings(base, crew[2]).model, 'claude-haiku-5-5');
  assert.equal(memberSettings(base, crew[2]).provider, 'claude-plan');
  assert.equal(memberSettings(base, { ...crew[1], model: 'gpt-test' }).openaiModel, 'gpt-test');
  assert.equal(memberSettings(base, crew[3]).localModel, 'qwen3-coder');
  assert.equal(memberName(base, crew[0]), 'Claude Opus 5.5 · Claude plan');
  assert.equal(memberName(base, crew[1]), 'Codex default · ChatGPT plan');
});

test('failures are classified so only "out of usage" and "unreachable" trigger failover', () => {
  assert.equal(classifyFailure("You've hit your limit · resets 3pm"), 'exhausted');
  assert.equal(classifyFailure('Claude AI usage limit reached|1750000000'), 'exhausted');
  assert.equal(classifyFailure('You exceeded your current quota (insufficient_quota)'), 'exhausted');
  assert.equal(classifyFailure('Insufficient Balance'), 'exhausted');
  assert.equal(classifyFailure('anything', 'billing_error'), 'exhausted');
  assert.equal(classifyFailure('Not logged in · Please run /login'), 'unavailable');
  assert.equal(classifyFailure('unexpected status 401 Unauthorized'), 'unavailable');
  assert.equal(classifyFailure('fetch failed (ECONNREFUSED)'), 'unavailable');
  assert.equal(classifyFailure('TypeError: cannot read properties of undefined'), 'other');
  assert.equal(classifyFailure('Tests failed: 3 failing'), 'other');
});

test('usage text and availability', () => {
  const now = 1_000_000_000_000;
  assert.equal(usageText('claude-plan', { leftPct: 62.4, window: '5h', resetsAt: now + 130 * 60000 }, now), '62% left (5h) · resets 2h 10m');
  assert.equal(usageText('deepseek', { balance: 4.2, spent: 0.031, currency: 'USD' }, now), '$4.20 left · $0.031 spent');
  assert.equal(usageText('local', {}, now), 'unlimited · local');
  assert.equal(usageText('anthropic', {}, now), 'pay-as-you-go API');
  assert.match(usageText('chatgpt', { exhausted: true, until: now + 45 * 60000, note: 'usage limit reached' }, now), /^OUT · back in 45m/);
  assert.equal(isAvailable({ exhausted: true, until: now - 1 }, now), true);
  assert.equal(isAvailable({ exhausted: true }, now), false);
  assert.equal(isAvailable(undefined, now), true);
});

test('sanitizeCrew drops junk, dedupes ids and caps size', () => {
  const out = sanitizeCrew(
    [{ id: 'x', provider: 'claude-plan' }, { id: 'x', provider: 'local', model: ' m ' }, { provider: 'nope' }, null, 'str'],
    ['claude-plan', 'local'],
  );
  assert.equal(out.length, 2);
  assert.notEqual(out[0].id, out[1].id);
  assert.equal(out[1].model, 'm');
  assert.equal(out[0].enabled, true);
});

test('mission log briefs keep the newest context within budget', () => {
  const log = new MissionLog();
  log.add('USER', 'user', 'Build a Blender animation of a bouncing ball');
  for (let i = 0; i < 300; i++) log.add('Opus', 'action', `Read file_${i}.py`);
  log.add('Haiku', 'say', 'Done: wrote anim.py');
  const brief = log.brief(2000);
  assert.ok(brief.length <= 2300);
  assert.match(brief, /Haiku\*\*: Done: wrote anim.py$/);
  assert.match(brief, /earlier entries omitted/);
  assert.equal(log.lastRequest(), 'Build a Blender animation of a bouncing ball');
  log.record('Opus', { kind: 'tool_start', id: '1', agentId: 'root', name: 'Edit', op: 'write', target: { kind: 'file', key: 'a.py', label: 'a.py', detail: '/p/a.py' }, input: {} });
  assert.match(log.brief(), /Opus ▸\*\*: Edit \/p\/a.py/);
});

test('each engine gets the instruction files it would not read on its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-instr-'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'use pnpm');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'run tests with make test');
  assert.match(sharedInstructions(dir, 'claude'), /AGENTS\.md[\s\S]*make test/);
  assert.doesNotMatch(sharedInstructions(dir, 'claude'), /use pnpm/);
  assert.match(sharedInstructions(dir, 'codex'), /CLAUDE\.md[\s\S]*use pnpm/);
  fs.rmSync(path.join(dir, 'AGENTS.md'));
  assert.equal(sharedInstructions(dir, 'codex'), ''); // Codex falls back to CLAUDE.md natively
  fs.rmSync(dir, { recursive: true });
});

test('plan usage parsing', () => {
  const now = Date.now();
  const iso = new Date(now + 3600_000).toISOString();
  const c = parseClaudeUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 38, resets_at: iso }, seven_day: { utilization: 71, resets_at: iso }, model_scoped: [] } as never });
  assert.equal(c.leftPct, 29);
  assert.equal(c.window, 'weekly');
  assert.equal(parseClaudeUsage({ rate_limits_available: false, rate_limits: null }).leftPct, undefined);
  const full = parseClaudeUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 100, resets_at: iso } } });
  assert.equal(full.exhausted, true);

  assert.equal(parseClaudeRateLimit({ status: 'allowed_warning', utilization: 0.9, rateLimitType: 'five_hour' }).leftPct?.toFixed(0), '10');
  const rej = parseClaudeRateLimit({ status: 'rejected', resetsAt: 1_800_000_000 });
  assert.equal(rej.exhausted, true);
  assert.equal(rej.until, 1_800_000_000_000);

  const g = parseCodexRateLimits({
    ordinaryUsageAllowed: true,
    rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1_800_500_000 } },
  });
  assert.deepEqual([g.leftPct, g.window, g.resetsAt, g.exhausted], [45, 'weekly', 1_800_500_000_000, undefined]);
  const blocked = parseCodexRateLimits({ ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null }, secondary: null } });
  assert.equal(blocked.exhausted, true);
});
