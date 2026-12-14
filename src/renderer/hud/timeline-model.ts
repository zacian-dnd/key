// Timeline Workbench model: turns the HudEvent stream into swimlanes, nodes and links. Pure logic, no DOM.

import type { HudEvent, ProviderId, ToolOp } from '../../shared/events.ts';
import type { Checkpoint } from '../../shared/missions.ts';

export type TlKind = 'prompt' | 'text' | 'tool' | 'delegate' | 'handoff' | 'review' | 'checkpoint' | 'error' | 'result' | 'routed' | 'notice';
export interface TlLane {
  id: string;
  label: string;
  provider?: ProviderId;
}
export interface TlNode {
  id: string;
  lane: string;
  t: number;
  kind: TlKind;
  label: string;
  detail?: string;
  op?: ToolOp;
  status?: 'running' | 'ok' | 'error';
  sha?: string;
  approved?: boolean;
}
export interface TlLink {
  from: string;
  to: string;
  kind: 'delegate' | 'handoff' | 'review';
}

export const YOU_LANE = 'You';
export const KEY_LANE = 'KEY';
export const MAX_NODES = 2000;
const TEXT_MERGE_MS = 2000;

interface Pending {
  from: string;
  lane: string;
  kind: TlLink['kind'];
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

function rank(id: string): number {
  return id === YOU_LANE ? 0 : id === KEY_LANE ? 2 : 1;
}

export class TimelineModel {
  lanes: TlLane[] = [];
  nodes: TlNode[] = [];
  links: TlLink[] = [];
  start = Date.now();
  end = Date.now();
  onChange: (() => void) | null = null;

  private seq = 0;
  private lead: string | null = null;
  private providers = new Map<string, ProviderId>();
  private pending: Pending[] = [];
  private toolNodes = new Map<string, TlNode>();
  private lastTextT = 0;

  reset(): void {
    this.lanes = [];
    this.nodes = [];
    this.links = [];
    this.pending = [];
    this.toolNodes.clear();
    this.providers.clear();
    this.lead = null;
    this.lastTextT = 0;
    this.start = this.end = Date.now();
    this.changed();
  }

  push(e: HudEvent, t: number = Date.now()): void {
    if (this.apply(e, t)) this.changed();
  }

  setCheckpoints(cps: Checkpoint[]): void {
    let dirty = false;
    for (const cp of cps) {
      const author = cp.author || KEY_LANE;
      const lane = author.startsWith('KEY · ') ? author.slice(6) : author;
      const id = 'cp-' + cp.sha;
      const label = clip(cp.message || cp.sha.slice(0, 7), 60);
      const existing = this.nodes.find((n) => n.id === id);
      if (existing) {
        if (existing.label !== label || existing.t !== cp.time || existing.lane !== lane) {
          existing.label = label;
          existing.t = cp.time;
          existing.lane = lane;
          this.ensureLane(lane);
          this.nodes.sort((a, b) => a.t - b.t);
          dirty = true;
        }
        continue;
      }
      this.addNode({ id, lane, t: cp.time, kind: 'checkpoint', label, detail: `${cp.sha.slice(0, 8)} · ${author}`, sha: cp.sha });
      dirty = true;
    }
    if (dirty) this.changed();
  }

  // ---------- internals ----------

  private changed(): void {
    this.onChange?.();
  }

  private laneOf(who?: string): string {
    return who || this.lead || KEY_LANE;
  }

  private ensureLane(id: string): void {
    if (this.lanes.some((l) => l.id === id)) return;
    this.lanes.push({ id, label: id, provider: this.providers.get(id) });
    this.lanes.sort((a, b) => rank(a.id) - rank(b.id)); // stable: keeps first-seen order inside a rank
  }

  private addNode(n: Omit<TlNode, 'id'> & { id?: string }): TlNode {
    const node: TlNode = { ...n, id: n.id ?? `n${++this.seq}` };
    this.ensureLane(node.lane);
    // keep sorted by time (almost always an append)
    let i = this.nodes.length;
    while (i > 0 && this.nodes[i - 1].t > node.t) i--;
    this.nodes.splice(i, 0, node);
    this.start = this.nodes[0].t;
    this.end = this.nodes[this.nodes.length - 1].t;
    // resolve links waiting for the first node of this lane
    if (this.pending.length) {
      const rest: Pending[] = [];
      for (const p of this.pending) {
        if (p.lane === node.lane && p.from !== node.id) this.links.push({ from: p.from, to: node.id, kind: p.kind });
        else rest.push(p);
      }
      this.pending = rest;
    }
    if (this.nodes.length > MAX_NODES) this.trim();
    return node;
  }

  private trim(): void {
    const drop = this.nodes.splice(0, this.nodes.length - MAX_NODES);
    const gone = new Set(drop.map((d) => d.id));
    for (const [k, v] of this.toolNodes) if (gone.has(v.id)) this.toolNodes.delete(k);
    this.links = this.links.filter((l) => !gone.has(l.from) && !gone.has(l.to));
    this.pending = this.pending.filter((p) => !gone.has(p.from));
    this.start = this.nodes[0].t;
  }

  private apply(e: HudEvent, t: number): boolean {
    switch (e.kind) {
      case 'crew': {
        let dirty = false;
        for (const m of e.members) {
          this.providers.set(m.name, m.member.provider);
          const lane = this.lanes.find((l) => l.id === m.name);
          if (lane && lane.provider !== m.member.provider) {
            lane.provider = m.member.provider;
            dirty = true;
          }
        }
        this.lead = e.members.find((m) => m.member.id === e.activeId)?.name ?? this.lead;
        return dirty;
      }
      case 'operator':
        this.addNode({ lane: YOU_LANE, t, kind: 'prompt', label: clip(e.text, 60), detail: e.text });
        return true;
      case 'text': {
        if (!e.text.trim()) return false;
        const lane = this.laneOf(e.who);
        const last = this.nodes[this.nodes.length - 1];
        if (last && last.kind === 'text' && last.lane === lane && t - this.lastTextT <= TEXT_MERGE_MS) {
          last.detail = (last.detail ?? '') + e.text;
          this.lastTextT = t;
          if (last.label.length < 80) last.label = clip(last.detail, 80);
          return true;
        }
        this.lastTextT = t;
        this.addNode({ lane, t, kind: 'text', label: clip(e.text, 80), detail: e.text });
        return true;
      }
      case 'tool_start': {
        const lane = this.laneOf(e.who);
        let node: TlNode;
        if (e.name === 'Delegate') {
          node = this.addNode({ lane, t, kind: 'delegate', label: `→ ${e.target.label}`, detail: e.target.detail, op: 'spawn', status: 'running' });
          this.pending.push({ from: node.id, lane: e.target.label, kind: 'delegate' });
        } else if (e.name === 'Review') {
          node = this.addNode({ lane, t, kind: 'review', label: `review: ${e.target.label}`, detail: e.target.detail, op: 'spawn', status: 'running' });
          this.pending.push({ from: node.id, lane: e.target.label, kind: 'review' });
        } else {
          node = this.addNode({ lane, t, kind: 'tool', label: e.target.label || e.name, detail: e.target.detail, op: e.op, status: 'running' });
        }
        this.toolNodes.set(e.id, node);
        return true;
      }
      case 'tool_end': {
        const n = this.toolNodes.get(e.id);
        if (!n) return false;
        this.toolNodes.delete(e.id);
        n.status = e.isError ? 'error' : 'ok';
        if (!n.detail && e.summary) n.detail = e.summary;
        return true;
      }
      case 'handoff':
        this.ensureLane(e.to);
        this.pending.push({ from: this.addNode({ lane: e.from, t, kind: 'handoff', label: `handoff → ${e.to}`, detail: e.reason }).id, lane: e.to, kind: 'handoff' });
        return true;
      case 'review': {
        if (e.stage !== 'verdict') return false;
        const start = [...this.nodes].reverse().find((n) => n.kind === 'review' && n.lane === e.author && n.approved === undefined && n.label === `review: ${e.reviewer}`);
        if (start && e.approved !== undefined) start.approved = e.approved;
        this.addNode({
          lane: e.reviewer,
          t,
          kind: 'review',
          label: e.approved === undefined ? 'review failed' : e.approved ? 'approved' : 'changes requested',
          detail: e.findings,
          approved: e.approved,
        });
        return true;
      }
      case 'routed':
        this.addNode({ lane: KEY_LANE, t, kind: 'routed', label: `routed → ${e.member}`, detail: `${e.category}: ${e.reason}` });
        return true;
      case 'result':
        this.addNode({
          lane: this.laneOf(),
          t,
          kind: 'result',
          label: e.success ? 'done' : 'finished with errors',
          detail: e.text,
          status: e.success ? 'ok' : 'error',
        });
        return true;
      case 'error':
        this.addNode({ lane: this.laneOf(), t, kind: 'error', label: clip(e.message, 60), detail: e.message, status: 'error' });
        return true;
      case 'notice':
        this.addNode({ lane: KEY_LANE, t, kind: 'notice', label: clip(e.message, 60), detail: e.message });
        return true;
      default:
        return false; // thinking, status, session, spend, todos, permission_*, remote, project, update, login_url, mission, agent_spawn
    }
  }
}
