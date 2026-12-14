import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TimelineModel } from '../src/renderer/hud/timeline-model.ts';
import type { HudEvent } from '../src/shared/events.ts';

function crew(names: string[], activeIdx = 0): HudEvent {
  return {
    kind: 'crew',
    mode: 'advisor',
    activeId: 'id' + activeIdx,
    members: names.map((name, i) => ({
      member: { id: 'id' + i, provider: i % 2 ? 'openai' : 'claude-plan', model: '', skills: '', enabled: true },
      name,
      ready: true,
      usage: {},
      role: i === 0 ? 'advisor' : 'member',
      state: 'idle',
    })),
  } as unknown as HudEvent;
}
const tool = (id: string, label: string, who?: string, name = 'Read'): HudEvent => ({
  kind: 'tool_start', id, agentId: 'root', name, op: name === 'Read' ? 'read' : 'spawn',
  target: { kind: 'file', key: label, label, detail: 'd-' + label }, input: {}, who,
});
const text = (s: string, who?: string): HudEvent => ({ kind: 'text', agentId: 'root', text: s, who });

test('lane from who, falling back to lead from crew, then KEY', () => {
  const m = new TimelineModel();
  m.push(text('hi'), 1000);
  assert.equal(m.nodes[0].lane, 'KEY');
  m.push(crew(['Opus', 'GPT']), 5000);
  m.push(tool('1', 'a.ts'), 6000);
  m.push(tool('2', 'b.ts', 'GPT'), 7000);
  assert.equal(m.nodes[1].lane, 'Opus');
  assert.equal(m.nodes[2].lane, 'GPT');
  assert.equal(m.lanes.find((l) => l.id === 'GPT')?.provider, 'openai');
  assert.equal(m.lanes.find((l) => l.id === 'Opus')?.provider, 'claude-plan');
});

test('tool start/end status', () => {
  const m = new TimelineModel();
  m.push(tool('1', 'a.ts', 'A'), 1);
  assert.equal(m.nodes[0].status, 'running');
  assert.equal(m.nodes[0].op, 'read');
  m.push({ kind: 'tool_end', id: '1', isError: false, summary: 's' }, 2);
  assert.equal(m.nodes[0].status, 'ok');
  m.push(tool('2', 'b.ts', 'A'), 3);
  m.push({ kind: 'tool_end', id: '2', isError: true, summary: 'boom' }, 4);
  assert.equal(m.nodes[1].status, 'error');
});

test('consecutive text collapses within 2s, not beyond', () => {
  const m = new TimelineModel();
  m.push(text('Hello ', 'A'), 1000);
  m.push(text('world', 'A'), 2500);
  assert.equal(m.nodes.length, 1);
  assert.equal(m.nodes[0].detail, 'Hello world');
  m.push(text('later', 'A'), 9000);
  assert.equal(m.nodes.length, 2);
  m.push(text('other lane', 'B'), 9100);
  assert.equal(m.nodes.length, 3);
});

test('ignored events change nothing', () => {
  const m = new TimelineModel();
  let n = 0;
  m.onChange = () => n++;
  m.push({ kind: 'thinking', agentId: 'root' });
  m.push({ kind: 'status', state: 'running' });
  m.push({ kind: 'spend', amount: 1, currency: 'USD' });
  assert.equal(m.nodes.length, 0);
  assert.equal(n, 0);
});

test('delegate links to the worker next node', () => {
  const m = new TimelineModel();
  m.push({ kind: 'tool_start', id: 'd', agentId: 'root', name: 'Delegate', op: 'spawn', target: { kind: 'agent', key: 'agent', label: 'Worker', detail: 'do it' }, input: { to: 'Worker' }, who: 'Lead' }, 1);
  assert.equal(m.nodes[0].kind, 'delegate');
  assert.equal(m.links.length, 0);
  m.push(tool('1', 'x.ts', 'Worker'), 2);
  assert.deepEqual(m.links, [{ from: m.nodes[0].id, to: m.nodes[1].id, kind: 'delegate' }]);
  m.push(tool('2', 'y.ts', 'Worker'), 3);
  assert.equal(m.links.length, 1);
});

test('handoff creates target lane and link', () => {
  const m = new TimelineModel();
  m.push(text('a', 'A'), 1);
  m.push({ kind: 'handoff', from: 'A', to: 'B', reason: 'usage limit' }, 2);
  assert.ok(m.lanes.some((l) => l.id === 'B'));
  assert.equal(m.nodes[1].kind, 'handoff');
  m.push(text('b', 'B'), 3);
  assert.deepEqual(m.links, [{ from: m.nodes[1].id, to: m.nodes[2].id, kind: 'handoff' }]);
});

test('review start links to reviewer, verdict marks approval', () => {
  const m = new TimelineModel();
  m.push({ kind: 'review', stage: 'start', reviewer: 'R', author: 'A', round: 1 }, 1);
  m.push({ kind: 'tool_start', id: 'r', agentId: 'root', name: 'Review', op: 'spawn', target: { kind: 'agent', key: 'agent', label: 'R', detail: 'x' }, input: {}, who: 'A' }, 2);
  assert.equal(m.nodes[0].kind, 'review');
  m.push(text('looks fine', 'R'), 3);
  assert.equal(m.links[0].kind, 'review');
  m.push({ kind: 'review', stage: 'verdict', reviewer: 'R', author: 'A', round: 1, approved: true, findings: 'ok' }, 4);
  assert.equal(m.nodes[0].approved, true);
  const v = m.nodes.find((n) => n.lane === 'R' && n.kind === 'review');
  assert.equal(v?.approved, true);
});

test('checkpoints upsert by sha', () => {
  const m = new TimelineModel();
  m.setCheckpoints([{ sha: 'abc1234', message: 'one', author: 'A', time: 100 }]);
  m.setCheckpoints([
    { sha: 'abc1234', message: 'one', author: 'A', time: 100 },
    { sha: 'def5678', message: 'two', author: 'KEY', time: 200 },
  ]);
  const cps = m.nodes.filter((n) => n.kind === 'checkpoint');
  assert.equal(cps.length, 2);
  assert.equal(cps[1].lane, 'KEY');
  assert.equal(cps[0].sha, 'abc1234');
  m.setCheckpoints([{ sha: 'abc1234', message: 'renamed', author: 'A', time: 100 }]);
  assert.equal(m.nodes.filter((n) => n.kind === 'checkpoint').length, 2);
  assert.equal(m.nodes.find((n) => n.sha === 'abc1234')?.label, 'renamed');
});

test('lane order: You first, KEY last', () => {
  const m = new TimelineModel();
  m.push({ kind: 'routed', member: 'A', category: 'c', reason: 'r' }, 1);
  m.push(text('x', 'A'), 2);
  m.push({ kind: 'operator', text: 'do it', source: 'desktop' }, 3);
  m.push(text('y', 'B'), 4);
  assert.deepEqual(m.lanes.map((l) => l.id), ['You', 'A', 'B', 'KEY']);
});

test('caps at 2000 nodes', () => {
  const m = new TimelineModel();
  for (let i = 0; i < 2100; i++) m.push(tool('t' + i, 'f' + i, 'A'), i * 10);
  assert.equal(m.nodes.length, 2000);
  assert.equal(m.nodes[0].label, 'f100');
});
