// Mission lifecycle on top of git checkpoints: one branch + worktree per
// mission, an automatic commit after every step, and apply / discard / rollback.
import {
  applyMission,
  checkpoints,
  closeWorktree,
  commitAll,
  discardMission,
  forkWorkspace,
  mergeFork,
  missionDiff,
  commitDiff,
  repoStatus,
  rollback,
  startMission,
  type Checkpoint,
  type Workspace,
} from './checkpoints.ts';

import fs from 'node:fs';
import path from 'node:path';
import type { MissionInfo, MissionStatus } from '../shared/missions.ts';
export type { MissionInfo, MissionStatus };

interface Live {
  info: MissionInfo;
  ws: Workspace;
}

interface Pending {
  authors: Set<string>;
  notes: string[];
  timer: ReturnType<typeof setTimeout> | null;
}

/** Tracks each project's current mission and its checkpoints. */
export class MissionControl {
  private live = new Map<string, Live>();
  private chains = new Map<string, Promise<unknown>>();
  private pending = new Map<string, Pending>();
  private worktreesDir: string;
  private emit: (projectId: string, info: MissionInfo | null) => void;

  constructor(worktreesDir: string, emit: (projectId: string, info: MissionInfo | null) => void) {
    this.worktreesDir = worktreesDir;
    this.emit = (projectId, info) => {
      this.save();
      emit(projectId, info);
    };
    this.load();
  }

  /** Unapplied missions survive a restart of KEY. */
  private get stateFile(): string {
    return path.join(this.worktreesDir, 'missions.json');
  }

  private load(): void {
    try {
      const rows = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Live[];
      for (const r of rows) if (r?.info?.projectId && r.ws?.path && fs.existsSync(r.ws.path)) this.live.set(r.info.projectId, r);
    } catch {
      /* first run */
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(this.worktreesDir, { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify([...this.live.values()]));
    } catch {
      /* best effort */
    }
  }

  get(projectId: string): MissionInfo | null {
    return this.live.get(projectId)?.info ?? null;
  }

  workspace(projectId: string): Workspace | null {
    return this.live.get(projectId)?.ws ?? null;
  }

  /** Serialise git operations per worktree. */
  private run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(job, job);
    this.chains.set(key, next.catch(() => {}));
    return next;
  }

  /**
   * Begin (or continue) the project's mission. An unapplied mission keeps
   * going; otherwise a new branch + worktree starts from the current HEAD.
   */
  async begin(projectId: string, repo: string, title: string): Promise<{ ws: Workspace; info: MissionInfo; resumed: boolean } | { error: string }> {
    const cur = this.live.get(projectId);
    if (cur && (cur.info.status === 'active' || cur.info.status === 'pending' || cur.info.status === 'rejected' || cur.info.status === 'conflict')) {
      cur.info.status = 'active';
      this.emit(projectId, cur.info);
      return { ws: cur.ws, info: cur.info, resumed: true };
    }
    const st = await repoStatus(repo);
    if (!st.git) return { error: 'git is not installed, so checkpoints are off.' };
    if (!st.isRepo || !st.hasCommits) return { error: 'This project is not a git repository yet, so checkpoints are off. Turn them on with INIT GIT in the bridge.' };
    const id = `m${Date.now().toString(36)}`;
    const ws = await startMission(repo, `${this.worktreesDir}/${projectId}`, id, title);
    const info: MissionInfo = { id, projectId, title, status: 'active', branch: ws.branch, worktree: ws.path, baseBranch: ws.baseBranch, checkpoints: [], startedAt: Date.now() };
    this.live.set(projectId, { info, ws });
    this.emit(projectId, info);
    return { ws, info, resumed: false };
  }

  /** Something may have changed files: commit shortly (steps close together share a commit). */
  touch(projectId: string, path: string, author: string, note: string): void {
    let p = this.pending.get(path);
    if (!p) this.pending.set(path, (p = { authors: new Set(), notes: [], timer: null }));
    p.authors.add(author);
    if (note && !p.notes.includes(note) && p.notes.length < 6) p.notes.push(note);
    if (p.timer) clearTimeout(p.timer);
    p.timer = setTimeout(() => void this.flush(projectId, path), 900);
  }

  /** Commit pending changes in a worktree now. */
  flush(projectId: string, path: string, author?: string, message?: string): Promise<Checkpoint | null> {
    const p = this.pending.get(path);
    if (p?.timer) clearTimeout(p.timer);
    this.pending.delete(path);
    const who = author ?? ([...(p?.authors ?? [])].join(' + ') || 'KEY');
    const msg = message ?? (p?.notes.length ? p.notes.join(', ') : 'checkpoint');
    return this.run(path, async () => {
      try {
        const c = await commitAll({ path }, `${who.split(' · ')[0]}: ${msg}`, who || 'KEY');
        if (c) await this.refresh(projectId);
        return c;
      } catch {
        return null;
      }
    });
  }

  async refresh(projectId: string): Promise<void> {
    const l = this.live.get(projectId);
    if (!l) return;
    try {
      l.info.checkpoints = await checkpoints(l.ws);
    } catch {
      /* worktree gone */
    }
    this.emit(projectId, l.info);
  }

  diff(projectId: string) {
    const l = this.live.get(projectId);
    return l ? missionDiff(l.ws) : null;
  }

  commitDiff(projectId: string, sha: string) {
    const l = this.live.get(projectId);
    return l ? commitDiff(l.ws, sha) : null;
  }

  setStatus(projectId: string, status: MissionStatus, extra: Partial<MissionInfo> = {}): void {
    const l = this.live.get(projectId);
    if (!l) return;
    Object.assign(l.info, { status }, extra);
    this.emit(projectId, l.info);
  }

  async apply(projectId: string): Promise<{ ok: boolean; message: string }> {
    const l = this.live.get(projectId);
    if (!l) return { ok: false, message: 'No mission to apply.' };
    await this.flush(projectId, l.ws.path, 'KEY', 'final changes');
    const d = await missionDiff(l.ws);
    if (!d.files.length) {
      await this.close(projectId, 'applied', 'Nothing to apply — the mission made no changes.');
      return { ok: true, message: 'Nothing to apply.' };
    }
    const r = await this.run(l.ws.path, () => applyMission(l.ws, l.info.title));
    if (!r.ok) {
      this.setStatus(projectId, 'conflict', { message: r.message });
      return { ok: false, message: r.message };
    }
    const n = `${d.files.length} file${d.files.length === 1 ? '' : 's'}`;
    const msg = r.merged ? `Applied ${n} to ${l.ws.baseBranch}.` : `Applied ${n} to your folder as uncommitted changes (it had uncommitted work of its own).`;
    await this.close(projectId, 'applied', msg, d.files);
    return { ok: true, message: msg };
  }

  async discard(projectId: string): Promise<void> {
    const l = this.live.get(projectId);
    if (!l) return;
    await this.run(l.ws.path, () => discardMission(l.ws));
    l.info.status = 'discarded';
    l.info.message = 'Discarded — your project is unchanged.';
    this.live.delete(projectId);
    this.emit(projectId, l.info);
  }

  async rollback(projectId: string, sha: string): Promise<void> {
    const l = this.live.get(projectId);
    if (!l) return;
    // 'start' = undo everything the mission did
    await this.run(l.ws.path, () => rollback(l.ws, sha === 'start' ? l.ws.base : sha));
    await this.refresh(projectId);
  }

  /** A side worktree for a parallel worker, from the mission's latest checkpoint. */
  async fork(projectId: string, name: string): Promise<Workspace | null> {
    const l = this.live.get(projectId);
    if (!l) return null;
    await this.flush(projectId, l.ws.path);
    return this.run(l.ws.path, () => forkWorkspace(l.ws, `${name}-${Date.now().toString(36)}`)).catch(() => null);
  }

  /** Merge a worker's side worktree back into the mission. */
  async join(projectId: string, fork: Workspace, author: string): Promise<{ ok: boolean; conflicts: string[] }> {
    const l = this.live.get(projectId);
    if (!l) return { ok: false, conflicts: [] };
    await this.flush(projectId, fork.path, author);
    await this.flush(projectId, l.ws.path);
    const r = await this.run(l.ws.path, () => mergeFork(l.ws, fork, author)).catch(() => ({ ok: false, conflicts: [] as string[] }));
    await this.refresh(projectId);
    return r;
  }

  private async close(projectId: string, status: MissionStatus, message: string, files?: string[]): Promise<void> {
    const l = this.live.get(projectId);
    if (!l) return;
    await this.run(l.ws.path, () => closeWorktree(l.ws));
    Object.assign(l.info, { status, message, files });
    this.live.delete(projectId);
    this.emit(projectId, l.info);
  }
}
