// Mission replay: record every HUD event of a mission with its timing, so the
// 3D map can scrub back through how it unfolded.
import fs from 'node:fs';
import path from 'node:path';
import type { HudEvent } from '../shared/events.ts';
import { slimEvent } from './remote.ts';

import type { ReplayFrame, ReplaySummary } from '../shared/missions.ts';
export type { ReplayFrame, ReplaySummary };

const SKIP = new Set<HudEvent['kind']>(['crew', 'remote', 'login_url', 'update', 'spend', 'permission_request', 'permission_cancelled', 'project']);

export class MissionRecorder {
  private dir: string;
  private cur: { summary: ReplaySummary; frames: ReplayFrame[]; t0: number } | null = null;

  constructor(dir: string) {
    this.dir = dir;
  }

  start(projectId: string, title: string): string {
    const id = `r${Date.now().toString(36)}`;
    this.cur = { summary: { id, projectId, title, startedAt: Date.now(), durationMs: 0, events: 0, status: 'running' }, frames: [], t0: Date.now() };
    return id;
  }

  push(e: HudEvent): void {
    if (!this.cur || SKIP.has(e.kind)) return;
    this.cur.frames.push({ t: Date.now() - this.cur.t0, e: slimEvent(e) });
    if (this.cur.frames.length > 20000) this.cur.frames.splice(0, 1000);
  }

  finish(status: ReplaySummary['status']): ReplaySummary | null {
    const c = this.cur;
    this.cur = null;
    if (!c || !c.frames.length) return null;
    c.summary.durationMs = Date.now() - c.t0;
    c.summary.events = c.frames.length;
    c.summary.status = status;
    const d = path.join(this.dir, c.summary.projectId);
    try {
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `${c.summary.id}.json`), JSON.stringify({ summary: c.summary, frames: c.frames }));
    } catch {
      /* best effort */
    }
    return c.summary;
  }

  list(projectId: string, limit = 40): ReplaySummary[] {
    const d = path.join(this.dir, projectId);
    let names: string[] = [];
    try {
      names = fs.readdirSync(d).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    return names
      .sort()
      .reverse()
      .slice(0, limit)
      .map((n) => {
        try {
          return (JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')) as { summary: ReplaySummary }).summary;
        } catch {
          return null;
        }
      })
      .filter((x): x is ReplaySummary => !!x);
  }

  load(projectId: string, id: string): { summary: ReplaySummary; frames: ReplayFrame[] } | null {
    if (!/^r[a-z0-9]+$/.test(id) || !/^[\w-]+$/.test(projectId)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, projectId, `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
}
