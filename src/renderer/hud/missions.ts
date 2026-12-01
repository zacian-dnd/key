// Mission UI: the bridge's SHIP SYSTEMS (checkpoints, cross review, routing,
// instruction sync, local compression), the MISSION BRANCH panel and the
// replay timeline.
import type { AppSettings, HudEvent, KeyApi, PublicSettings } from '../../shared/events';
import { memberModel, memberName, type CrewMember } from '../../shared/crew';
import type { MissionInfo, MissionPrefs, ReplayFrame, ReplaySummary } from '../../shared/missions';
import { CATEGORY_LABEL, type Category } from '../../shared/router';
import { esc, fmtDuration } from './format';

// ------------------------------------------------------------------ ship systems

export interface SystemsCtx {
  api: KeyApi;
  settings: PublicSettings;
  save: (patch: Partial<AppSettings>) => Promise<void>;
  note: (text: string) => void;
}

const toggle = (key: keyof MissionPrefs, on: boolean, label: string, hint: string, disabled = false) => `
  <label class="sys-row${disabled ? ' off' : ''}">
    <input type="checkbox" data-pref="${key}" ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
    <span><b>${label}</b><small>${hint}</small></span>
  </label>`;

/** The bridge's left console: how missions run in this star system. */
export function renderShipSystems(el: HTMLElement, ctx: SystemsCtx): void {
  const s = ctx.settings;
  const p = s.mission;
  const others = s.crew.filter((m) => m.enabled);
  const local = !!(s.localBaseUrl && s.localModel);
  el.innerHTML = `
    <div class="panel-head"><span>SHIP SYSTEMS</span><span class="count">THIS STAR SYSTEM</span></div>
    <div class="sys-body">
      ${toggle('checkpoints', p.checkpoints, 'Git checkpoints', 'Each mission gets its own branch + worktree and a commit after every step. Roll back any step; parallel workers never clash.')}
      <div class="sys-sub"><button class="btn small" data-act="init">INIT GIT</button><small>Not a git repo yet? This makes one (with a first commit).</small></div>
      ${toggle('autoApply', p.autoApply, 'Auto-apply', 'Finished missions go into your folder automatically. Off: you press APPLY.', !p.checkpoints)}
      ${toggle('review', p.review, 'Cross review', 'Before anything is applied, a model from another provider reviews the changes; the author fixes what it finds.', !p.checkpoints)}
      <label class="sys-sub"><span>REVIEWER</span>
        <select data-f="reviewer" ${!p.review || !p.checkpoints ? 'disabled' : ''}>
          <option value="">Auto · a different model family</option>
          ${others.map((m) => `<option value="${m.id}" ${p.reviewerId === m.id ? 'selected' : ''}>${esc(memberName(s, m))}</option>`).join('')}
        </select>
      </label>
      ${toggle('syncInstructions', p.syncInstructions, 'One instructions file', 'Keep CLAUDE.md, AGENTS.md and GEMINI.md identical, so every model follows the same rules.')}
      <div class="sys-sub"><button class="btn small" data-act="sync">SYNC NOW</button><span class="sys-sync"></span></div>
      ${toggle('compressLocal', p.compressLocal, 'Local context compression', local ? `${esc(s.localModel)} summarises the mission log in the background, so handoffs stay small. Free.` : 'Needs a local model (CONFIG → Local). Handoffs use the recent log meanwhile.')}
    </div>`;

  const save = (patch: Partial<MissionPrefs>) => ctx.save({ mission: { ...s.mission, ...patch } });
  el.querySelectorAll<HTMLInputElement>('[data-pref]').forEach((i) =>
    i.addEventListener('change', () => void save({ [i.dataset.pref as keyof MissionPrefs]: i.checked } as Partial<MissionPrefs>)),
  );
  el.querySelector<HTMLSelectElement>('[data-f="reviewer"]')!.addEventListener('change', (e) => void save({ reviewerId: (e.target as HTMLSelectElement).value || null }));
  const syncLine = el.querySelector<HTMLElement>('.sys-sync')!;
  const runSync = async (prefer?: string) => {
    const r = await ctx.api.syncInstructionsNow(prefer);
    syncLine.innerHTML = esc(r.message);
    if (r.action === 'conflict' && r.files?.length) {
      syncLine.innerHTML += `<div class="sys-keep">${r.files.map((f) => `<button class="chip-sm" data-keep="${esc(f)}">KEEP ${esc(f)}</button>`).join(' ')}</div>`;
      syncLine.querySelectorAll<HTMLButtonElement>('[data-keep]').forEach((b) => b.addEventListener('click', () => void runSync(b.dataset.keep)));
    }
  };
  el.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.dataset.act === 'sync') return runSync();
      b.disabled = true;
      const r = await ctx.api.initGit();
      b.disabled = false;
      ctx.note(r.message);
    }),
  );
}

// ------------------------------------------------------------------ mission branch panel

const STATUS_TEXT: Record<MissionInfo['status'], string> = {
  active: 'IN PROGRESS',
  pending: 'READY TO APPLY',
  applied: 'APPLIED',
  discarded: 'DISCARDED',
  rejected: 'REVIEW: CHANGES REQUESTED',
  conflict: 'CONFLICT',
};

function ago(t: number): string {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
}

export interface MissionPanelCtx {
  api: KeyApi;
  running: () => boolean;
  note: (text: string, error?: boolean) => void;
}

/** MISSION BRANCH: checkpoints with one-click rollback, review verdict, APPLY / DISCARD. */
export function renderMissionPanel(el: HTMLElement, m: MissionInfo | null, ctx: MissionPanelCtx): void {
  const sec = el.closest('section') as HTMLElement | null;
  if (sec) sec.hidden = !m;
  if (!m) {
    el.innerHTML = '';
    return;
  }
  const open = m.status === 'active' || m.status === 'pending' || m.status === 'rejected' || m.status === 'conflict';
  const cps = [...m.checkpoints].reverse();
  const busy = ctx.running();
  el.innerHTML = `
    <div class="mb-top">
      <span class="mb-status mb-${m.status}">${STATUS_TEXT[m.status]}</span>
      <span class="mb-branch" title="${esc(m.worktree)}">⎇ ${esc(m.branch)}</span>
    </div>
    ${m.review ? `<div class="mb-review ${m.review.approved ? 'ok' : 'bad'}"><b>${m.review.approved ? '✓ APPROVED' : '✕ CHANGES REQUESTED'}</b> by ${esc(m.review.reviewer)}${m.review.rounds > 1 ? ` · ${m.review.rounds} rounds` : ''}${m.review.findings && !m.review.approved ? `<details><summary>Findings</summary><pre>${esc(m.review.findings)}</pre></details>` : ''}</div>` : ''}
    ${m.message ? `<div class="mb-msg">${esc(m.message)}</div>` : ''}
    ${open ? `<ol class="mb-cps">${cps.length ? cps.map((c, i) => `<li><span class="mb-dot"></span><span class="mb-cm" title="${esc(c.sha)}">${esc(c.message)}</span><span class="mb-by">${esc(c.author.replace(/^KEY · /, ''))} · ${ago(c.time)}</span>${i > 0 ? `<button class="link-btn" data-rb="${c.sha}" title="Undo every step after this one" ${busy ? 'disabled' : ''}>↺ BACK HERE</button>` : ''}</li>`).join('') : '<li class="empty">No checkpoints yet — every step that changes files becomes one.</li>'}</ol>` : ''}
    ${open ? `<div class="mb-actions">
      ${m.checkpoints.length ? `<button class="btn small" data-rb="start" ${busy ? 'disabled' : ''} title="Undo everything this mission did">↺ UNDO ALL</button>` : ''}
      <button class="btn small primary" data-act="apply" ${busy ? 'disabled' : ''}>${m.status === 'rejected' ? 'APPLY ANYWAY' : 'APPLY'}</button>
      <button class="btn small danger" data-act="discard" ${busy ? 'disabled' : ''}>DISCARD</button>
    </div>` : ''}`;

  el.querySelectorAll<HTMLButtonElement>('[data-rb]').forEach((b) =>
    b.addEventListener('click', async () => {
      const sha = b.dataset.rb!;
      if (!confirm(b.dataset.rb === 'start' ? 'Undo everything this mission did?' : 'Undo every step after this checkpoint?')) return;
      await ctx.api.rollbackMission(sha);
    }),
  );
  el.querySelector<HTMLButtonElement>('[data-act="apply"]')?.addEventListener('click', async () => {
    const r = await ctx.api.applyMission();
    ctx.note(r.message, !r.ok);
  });
  el.querySelector<HTMLButtonElement>('[data-act="discard"]')?.addEventListener('click', async () => {
    if (!confirm('Throw this mission away? Your folder stays as it is.')) return;
    await ctx.api.discardMission();
  });
}

// ------------------------------------------------------------------ track record

export async function renderTrackRecord(el: HTMLElement, api: KeyApi, s: PublicSettings, m: CrewMember): Promise<void> {
  const rows = Object.entries(await api.memberStats(m.provider, memberModel(s, m))).filter(([, r]) => r && r.runs + r.rejected > 0);
  if (!rows.length) {
    el.innerHTML = '<small>No results yet. KEY learns what this model is good at as it works.</small>';
    return;
  }
  rows.sort((a, b) => b[1].runs - a[1].runs);
  el.innerHTML = `<ul class="tr-list">${rows
    .map(([c, r]) => {
      const pct = r.runs ? Math.round((r.ok / r.runs) * 100) : 0;
      return `<li><span>${esc(CATEGORY_LABEL[c as Category] ?? c)}</span><span class="tr-bar"><i style="width:${pct}%"></i></span><span class="tr-n">${pct}% · ${r.runs}${r.rejected ? ` · ${r.rejected}↩` : ''}</span></li>`;
    })
    .join('')}</ul><small>Success rate per kind of task · ↩ = sent back by a reviewer. Smart routing uses this.</small>`;
}

// ------------------------------------------------------------------ replay

export interface ReplayHooks {
  /** Clear the map and feed. */
  reset: () => void;
  /** Feed one recorded event to the HUD. */
  apply: (e: HudEvent) => void;
  /** Entering / leaving replay. */
  onMode: (replaying: boolean) => void;
  running: () => boolean;
}

/** The timeline under the map: pick a past mission, scrub, play at 1×/4×/16×, back to LIVE. */
export class ReplayBar {
  private el: HTMLElement;
  private api: KeyApi;
  private hooks: ReplayHooks;
  private frames: ReplayFrame[] = [];
  private summary: ReplaySummary | null = null;
  private idx = 0; // frames applied so far
  private t = 0;
  private playing = false;
  private speed = 4;
  private last = 0;
  active = false;

  constructor(el: HTMLElement, api: KeyApi, hooks: ReplayHooks) {
    this.el = el;
    this.api = api;
    this.hooks = hooks;
    el.innerHTML = `
      <button class="chip" data-act="play" title="Play / pause (space)">▶</button>
      <div class="rp-speed">${[1, 4, 16].map((x) => `<button data-speed="${x}" class="${x === this.speed ? 'on' : ''}">${x}×</button>`).join('')}</div>
      <input type="range" min="0" max="1000" value="0" step="1" class="rp-slider" aria-label="Mission timeline" />
      <span class="rp-time">0:00 / 0:00</span>
      <select class="rp-pick" aria-label="Recorded missions"></select>
      <button class="chip live" data-act="live" title="Back to the live map">● LIVE</button>`;
    const slider = this.q<HTMLInputElement>('.rp-slider');
    slider.addEventListener('input', () => {
      this.pause();
      this.seek((Number(slider.value) / 1000) * this.duration);
    });
    this.q('[data-act="play"]').addEventListener('click', () => (this.playing ? this.pause() : this.play()));
    this.q('[data-act="live"]').addEventListener('click', () => this.close());
    this.el.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) =>
      b.addEventListener('click', () => {
        this.speed = Number(b.dataset.speed);
        this.el.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
      }),
    );
    this.q<HTMLSelectElement>('.rp-pick').addEventListener('change', (e) => void this.load((e.target as HTMLSelectElement).value));
  }

  private q<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.el.querySelector(sel) as T;
  }

  private get duration(): number {
    return Math.max(1, this.summary?.durationMs ?? this.frames[this.frames.length - 1]?.t ?? 1);
  }

  /** Open the timeline with the newest recorded mission. Returns false when there is nothing to replay. */
  async open(): Promise<boolean> {
    if (this.hooks.running()) return false;
    const list = await this.api.listReplays();
    if (!list.length) return false;
    this.q<HTMLSelectElement>('.rp-pick').innerHTML = list
      .map((r) => `<option value="${r.id}">${esc(new Date(r.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${esc(r.title.slice(0, 48))} · ${fmtDuration(r.durationMs)}${r.status === 'ok' ? '' : ` · ${r.status}`}</option>`)
      .join('');
    this.active = true;
    this.el.hidden = false;
    this.hooks.onMode(true);
    await this.load(list[0].id);
    return true;
  }

  close(): void {
    if (!this.active) return;
    this.pause();
    this.active = false;
    this.el.hidden = true;
    this.frames = [];
    this.hooks.reset();
    this.hooks.onMode(false);
  }

  private async load(id: string): Promise<void> {
    this.pause();
    const r = await this.api.loadReplay(id);
    if (!r) return;
    this.summary = r.summary;
    this.frames = r.frames;
    this.restart();
    this.play();
  }

  private restart(): void {
    this.hooks.reset();
    this.idx = 0;
    this.t = 0;
    this.paint();
  }

  /** Jump to a moment: forward applies the events in between, backward rebuilds from the start. */
  seek(t: number): void {
    t = Math.max(0, Math.min(this.duration, t));
    if (t < this.t) this.restart();
    this.t = t;
    while (this.idx < this.frames.length && this.frames[this.idx].t <= t) this.hooks.apply(this.frames[this.idx++].e);
    this.paint();
  }

  play(): void {
    if (!this.frames.length) return;
    if (this.t >= this.duration) this.restart();
    this.playing = true;
    this.last = performance.now();
    this.q('[data-act="play"]').textContent = '❚❚';
    const tick = (now: number) => {
      if (!this.playing || !this.active) return;
      this.seek(this.t + (now - this.last) * this.speed);
      this.last = now;
      if (this.t >= this.duration) return this.pause();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  pause(): void {
    this.playing = false;
    const b = this.el.querySelector('[data-act="play"]');
    if (b) b.textContent = '▶';
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  private paint(): void {
    const fmt = (ms: number) => {
      const s = Math.round(ms / 1000);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    this.q<HTMLInputElement>('.rp-slider').value = String(Math.round((this.t / this.duration) * 1000));
    this.q('.rp-time').textContent = `${fmt(this.t)} / ${fmt(this.duration)}`;
  }
}
