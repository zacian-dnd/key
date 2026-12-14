import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/800.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/jetbrains-mono/400.css';
import {
  PROVIDERS,
  providerReady,
  ROOT_AGENT,
  type HudEvent,
  type PermissionDecision,
  type ProviderId,
  type ProviderInfo,
  type PublicSettings,
  type TodoItem,
  type ToolOp,
} from '../shared/events';
import { memberName, usageText, type CrewMode, type CrewStatus } from '../shared/crew';
import type { MissionInfo, ReplayFrame, ReplaySummary } from '../shared/missions';
import { getApi } from './api';
import { DEMO_DIFFS, DemoRunner, demoDiffUpTo, demoSha } from './demo';
import { esc, fmtDuration, fmtTokens, inputSummary, md, plain } from './hud/format';
import { modalOpen, openSettings, PermissionPrompter } from './hud/modals';
import { Sfx } from './hud/sfx';
import { openPhoneLink } from './hud/phone';
import { openSkills } from './hud/skills';
import { openPort, toolList } from './hud/port';
import { renderMissionSettings } from './hud/missions';
import { TimelineModel, type TlNode } from './hud/timeline-model';
import { TimelineView } from './hud/timeline';
import { DiffView } from './hud/diffview';

// ------------------------------------------------------------------ setup

const api = getApi();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
document.body.classList.add(api.platform === 'darwin' ? 'mac' : api.platform === 'win32' ? 'win' : 'other');

const sfx = new Sfx();
const params = new URLSearchParams(location.search);

const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
};

let settings: PublicSettings | null = null;
let mode: 'live' | 'demo' | 'replay' = 'live';
let mission: MissionInfo | null = null;
let running = false;
let taskStart = 0;
let lastOutcome: 'done' | 'error' | null = null;
let totals = { cost: 0, inTok: 0, outTok: 0 };
let demoName = 'aurora';
const agentNames = new Map<string, string>([[ROOT_AGENT, 'KEY']]);

const model = new TimelineModel();
const view = new TimelineView($('tl-host'), model);
const diff = new DiffView($('diff-host'));

interface ToolTrack {
  el: HTMLDivElement;
}
const tools = new Map<string, ToolTrack>();

const demo = new DemoRunner((e) => handle(e));
const prompter = new PermissionPrompter(
  (id, d) => respond(id, d),
  () => sfx.alert(),
);

function respond(id: string, d: PermissionDecision): void {
  if (mode === 'demo') demo.respond(id, d);
  else void api.respondPermission(id, d);
}

// ------------------------------------------------------------------ crew + spend

let crewMembers: CrewStatus[] = [];
let crewActive: string | null = null;
let crewMode: CrewMode = 'single';
let spendCurrency = 'USD';
let spendKnown = false;
let spendBalance: number | undefined;

/** The crew member leading now (or who will lead next). */
function leadStatus(): CrewStatus | undefined {
  const usable = (m: CrewStatus) => m.member.enabled && m.state !== 'exhausted' && m.state !== 'offline';
  const adv = crewMembers.find((m) => m.role === 'advisor');
  return (
    crewMembers.find((m) => m.member.id === crewActive) ??
    (adv && usable(adv) ? adv : undefined) ??
    crewMembers.find(usable) ??
    adv ??
    crewMembers[0]
  );
}
function providerInfo(): ProviderInfo {
  const p = leadStatus()?.member.provider ?? settings?.provider ?? 'anthropic';
  return PROVIDERS.find((x) => x.id === p) ?? PROVIDERS[0];
}
function money(amount: number, currency: string, digits = 2): string {
  const sym = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency + ' ';
  return sym + amount.toFixed(amount > 0 && amount < 0.1 ? 4 : digits);
}
function costText(usd: number, billing: ProviderInfo['billing'], digits = 2): string {
  if (billing === 'api') return '$' + usd.toFixed(digits);
  if (billing === 'metered') return money(usd, spendCurrency, digits);
  return billing === 'plan' ? 'plan' : billing === 'free' ? 'free' : 'billed by provider';
}

const PROVIDER_COLOR: Record<ProviderId, string> = {
  anthropic: '#ff9b6b',
  'claude-plan': '#ff9b6b',
  openai: '#6dffb3',
  chatgpt: '#6dffb3',
  deepseek: '#7aa2ff',
  local: '#b48cff',
};
const MUTED = '#7f95a3';
const OP_COLOR: Record<ToolOp, string> = {
  read: '#5fe9ff',
  write: '#ffb547',
  exec: '#6dffb3',
  search: '#b48cff',
  fetch: '#7aa2ff',
  spawn: '#ff7ae0',
  plan: '#9fb3c0',
  other: '#9fb3c0',
};
const OP_ICON: Record<ToolOp, string> = { read: '◇', write: '◆', search: '⌕', exec: '▮', fetch: '◎', plan: '☰', spawn: '✦', other: '•' };

function memberColor(name: string): string {
  const m = crewMembers.find((c) => c.name === name);
  return m ? PROVIDER_COLOR[m.member.provider] : MUTED;
}
/** Small coloured chip with a model's short name. */
function chip(name: string): string {
  return `<span class="mchip" style="--c:${memberColor(name)}" title="${esc(name)}">${esc(name.split(' · ')[0])}</span>`;
}

function shortPath(p: string, n = 44): string {
  return p.length > n ? '…' + p.slice(-(n - 1)) : p;
}
function setCwdText(p: string): void {
  $('cwd-text').textContent = shortPath(p);
  $('chip-folder').title = p + ' — click to change';
}
function activeProject() {
  return settings?.projects.find((p) => p.id === settings?.activeProjectId) ?? null;
}

// ------------------------------------------------------------------ transcript

const feed = $('feed');
const MAX_ENTRIES = 700;

function entry(cls: string, html: string, t = Date.now()): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'ev ' + cls;
  d.dataset.t = String(t);
  d.innerHTML = html;
  return d;
}

function addEntry(el: HTMLElement): void {
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  feed.appendChild(el);
  while (feed.childElementCount > MAX_ENTRIES) feed.firstElementChild?.remove();
  if (nearBottom && mode !== 'replay') feed.scrollTop = feed.scrollHeight;
}

/** A line the app itself says (not the crew). */
function note(text: string, err = false): void {
  addEntry(entry(err ? 'err' : 'note', esc(text)));
}

function agentLabel(id: string): string {
  return agentNames.get(id) ?? 'Subagent';
}
function whoOf(e: { agentId?: string; who?: string }): string {
  if (e.who) return e.who;
  if (e.agentId && e.agentId !== ROOT_AGENT) return agentLabel(e.agentId);
  return leadStatus()?.name ?? 'KEY';
}

let hlEl: HTMLElement | null = null;
function clearHl(): void {
  hlEl?.classList.remove('hl');
  hlEl = null;
}
/** Scroll the transcript to the entry nearest at-or-after time t. */
function jumpToEntry(t: number): void {
  clearHl();
  const els = Array.from(feed.children) as HTMLElement[];
  const el = els.find((x) => Number(x.dataset.t) >= t) ?? els[els.length - 1];
  if (!el) return;
  el.classList.add('hl');
  hlEl = el;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function renderTodos(todos: TodoItem[]): void {
  const done = todos.filter((t) => t.status === 'completed').length;
  $('todos-wrap').hidden = todos.length === 0;
  $('todo-count').textContent = todos.length ? `${done}/${todos.length}` : '';
  $('todos').innerHTML = todos
    .map((t) => `<li class="${t.status}"><span class="box"></span><span>${esc(t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content)}</span></li>`)
    .join('');
}

// ------------------------------------------------------------------ top bar

type UiState = 'idle' | 'running' | 'waiting' | 'error' | 'done';
let uiState: UiState = 'idle';
const STATE_TEXT: Record<UiState, string> = { idle: 'IDLE', running: 'RUNNING', waiting: 'WAITING', error: 'ERROR', done: 'DONE' };

function paintStatus(note?: string): void {
  const chipEl = $('status-chip');
  chipEl.className = 'status-chip ' + uiState;
  let text = note ? note.toUpperCase().slice(0, 28) : STATE_TEXT[uiState];
  if (!note && (uiState === 'running' || uiState === 'waiting')) text += ' · ' + fmtDuration(Date.now() - taskStart);
  $('status-text').textContent = text;
}

function setStatus(s: UiState, text?: string): void {
  uiState = s;
  const busy = s === 'running' || s === 'waiting';
  if (busy && !running) taskStart = Date.now();
  const changed = running !== busy;
  running = busy;
  paintStatus(text);
  $('btn-stop').hidden = !busy;
  $('btn-send').hidden = busy;
  if (changed) renderMissionHead();
}
setInterval(() => {
  if (running) paintStatus();
}, 1000);

function projectName(): string {
  return mode === 'demo' ? demoName : activeProject()?.name ?? '—';
}
function renderTop(): void {
  $('proj-name').textContent = projectName();
  $('proj-name').parentElement!.hidden = projectName() === '—';
  const br = $('proj-branch');
  const name = mission?.branch ?? '';
  br.hidden = !name;
  br.textContent = name ? '⎇ ' + name : '';
  const m = mode === 'demo' ? crewMode : settings?.crewMode ?? crewMode;
  document.querySelectorAll<HTMLButtonElement>('#mode-seg [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  $<HTMLInputElement>('failover').checked = settings?.failover ?? true;
}

function updateMeter(): void {
  const billing = mode === 'demo' ? 'api' : providerInfo().billing;
  const lead = leadStatus();
  $('t-tokens').textContent = fmtTokens(totals.inTok + totals.outTok);
  const planLeft = billing === 'plan' ? lead?.usage.leftPct : undefined;
  $('t-cost').textContent =
    billing === 'plan'
      ? planLeft !== undefined
        ? `${Math.round(planLeft)}% left`
        : 'plan'
      : billing === 'external' || (billing === 'metered' && !spendKnown)
        ? '—'
        : costText(totals.cost, billing);
  $('meter').title =
    billing === 'plan'
      ? lead
        ? usageText(lead.member.provider, lead.usage)
        : ''
      : billing === 'external'
        ? 'Usage is billed by the provider'
        : billing === 'metered' && !spendKnown
          ? 'Live cost unavailable (couldn’t read your DeepSeek balance)'
          : billing === 'metered' && spendBalance !== undefined
            ? `Live from your account balance (now ${money(spendBalance, spendCurrency)})`
            : 'Tokens and spend this session';
}

// ------------------------------------------------------------------ left rail

function renderProjects(): void {
  const list = $('projects');
  const ps = settings?.projects ?? [];
  list.innerHTML = ps
    .map((p) => {
      const on = p.id === settings?.activeProjectId && mode !== 'demo';
      const pending = on && !!mission && (mission.status === 'pending' || mission.status === 'rejected' || mission.status === 'conflict');
      return `<li class="proj${on ? ' on' : ''}" data-id="${esc(p.id)}" title="${esc(p.cwd)}" tabindex="0"><span class="pn">${esc(p.name)}</span>${pending ? '<i class="pend" title="A finished mission is waiting to be applied"></i>' : ''}</li>`;
    })
    .join('');
  list.querySelectorAll<HTMLElement>('.proj').forEach((li) => {
    const go = () => void switchProject(li.dataset.id!);
    li.addEventListener('click', go);
    li.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        go();
      }
    });
  });
  const empty = !!settings && ps.length === 0 && mode !== 'demo';
  $('main').classList.toggle('is-empty', empty);
  $('empty-card').hidden = !empty;
}

function renderCrew(): void {
  const list = $('crew');
  const shown = crewMembers.filter((c) => c.member.enabled);
  if (!shown.length) {
    list.innerHTML = '<li class="empty">No models yet — add some in settings.</li>';
    return;
  }
  const lead = leadStatus();
  list.innerHTML = shown
    .map((c) => {
      const state = c.state === 'working' ? 'working' : c.state === 'idle' ? 'idle' : 'out';
      const text = c.ready ? usageText(c.member.provider, c.usage) : 'not set up';
      const star = c.role === 'advisor' && crewMode !== 'routed' ? '<span class="star" title="Advisor">★</span>' : '';
      return `<li class="crew-m ${state}${c === lead && running ? ' lead' : ''}" title="${esc(c.member.skills)}" tabindex="0">
        <i class="cdot" style="--c:${PROVIDER_COLOR[c.member.provider]}"></i>
        <div class="cm-main"><div class="cm-name">${star}${esc(c.name)}</div><div class="cm-usage">${esc(text)}</div></div>
        <span class="cm-state">${state}</span></li>`;
    })
    .join('');
  list.querySelectorAll<HTMLElement>('.crew-m').forEach((li) => {
    li.addEventListener('click', () => {
      showSettings(false);
      document.getElementById('f-crew')?.scrollIntoView({ block: 'start' });
    });
  });
  renderTop();
}
$('btn-usage').addEventListener('click', () => {
  $('crew').insertAdjacentHTML('afterbegin', '<li class="empty">Re-checking usage…</li>');
  void api.refreshUsage();
});

function renderMissionSettingsPanel(): void {
  if (!settings) return;
  renderMissionSettings($('mset'), {
    api,
    settings,
    save: async (patch) => {
      if (mode === 'demo') return;
      settings = await api.saveSettings(patch);
      applySettings();
    },
    note: (t) => note(t),
  });
}

// ---- projects
async function resetWorkspace(): Promise<void> {
  tools.clear();
  agentNames.clear();
  agentNames.set(ROOT_AGENT, 'KEY');
  feed.innerHTML = '';
  clearHl();
  totals = { cost: 0, inTok: 0, outTok: 0 };
  spendKnown = false;
  lastOutcome = null;
  renderTodos([]);
  resetTimeline();
  selectedCp = null;
  $('diff-head').hidden = true;
  mission = null;
  renderMissionHead();
  diff.show(null, 'All changes');
  updateMeter();
  renderTop();
}

function resetTimeline(): void {
  model.reset();
  // lane colours come from the crew; reset() forgot them
  if (crewMembers.length) model.push({ kind: 'crew', members: crewMembers, activeId: crewActive, mode: crewMode });
  view.selected = null;
  view.setPlayhead(null);
  view.follow = true;
  updateTlEmpty();
}

function updateTlEmpty(): void {
  $('tl-empty').hidden = model.nodes.length > 0;
}
const prevChange = model.onChange;
model.onChange = () => {
  prevChange?.();
  updateTlEmpty();
};

async function enterProject(next: PublicSettings, announce: string): Promise<void> {
  settings = next;
  await resetWorkspace();
  applySettings();
  note(announce);
  await loadMission();
  void refreshReplays();
  refreshDiff(true);
}

async function switchProject(id: string): Promise<void> {
  if (!settings || id === settings.activeProjectId && mode !== 'demo') return;
  if (running) {
    note('Finish or stop the current mission before switching projects.', true);
    return;
  }
  if (mode === 'replay') exitReplay(true);
  mode = 'live';
  const next = await api.selectProject(id);
  await enterProject(next, `Opened ${next.projects.find((p) => p.id === next.activeProjectId)?.name ?? 'project'} · ${next.cwd}`);
}

async function addProject(): Promise<void> {
  if (running) return;
  const next = await api.addProject();
  if (!next) return;
  if (mode === 'replay') exitReplay(true);
  mode = 'live';
  await enterProject(next, `Added ${next.projects.find((p) => p.id === next.activeProjectId)?.name ?? 'project'} · ${next.cwd}`);
  sfx.engage();
}

function portProjects(): void {
  if (running) {
    note('Finish or stop the current mission before porting projects.', true);
    return;
  }
  openPort(api, (next) => {
    if (!next) return;
    const had = settings?.activeProjectId;
    if (had !== next.activeProjectId) {
      void enterProject(next, `Port complete · ${next.projects.length} project${next.projects.length === 1 ? '' : 's'}`);
    } else {
      settings = next;
      applySettings();
      note(`Port complete · ${next.projects.length} project${next.projects.length === 1 ? '' : 's'}`);
    }
    $('empty-port').hidden = true;
    sfx.engage();
  });
}

/** Empty workbench on first run: offer the projects other tools already know about. */
async function offerPort(): Promise<void> {
  try {
    const scan = await api.scanForeignProjects();
    const n = scan.projects.filter((p) => !p.inKey).length;
    if (!n || (settings?.projects.length ?? 0) > 0) return;
    $('empty-port-text').innerHTML = `Found <strong>${n} project${n === 1 ? '' : 's'}</strong> you worked on with ${esc(toolList(scan))}.`;
    $('empty-port').hidden = false;
  } catch {
    /* scanning is a nicety */
  }
}

$('btn-port').addEventListener('click', portProjects);
$('btn-port-2').addEventListener('click', portProjects);
$('btn-add-project').addEventListener('click', () => void addProject());
$('btn-add-project-2').addEventListener('click', () => void addProject());
$('btn-demo-2').addEventListener('click', startDemo);
$('btn-skills').addEventListener('click', () => openSkills(api, (m) => note(m)));

// rail collapse
function setRail(open: boolean): void {
  document.body.classList.toggle('rail-closed', !open);
  lsSet('key.rail', open ? '1' : '0');
}
setRail(lsGet('key.rail') !== '0');
$('btn-rail').addEventListener('click', () => setRail(document.body.classList.contains('rail-closed')));
$('mset-wrap').addEventListener('toggle', () => lsSet('key.mset', ($('mset-wrap') as HTMLDetailsElement).open ? '1' : '0'));
($('mset-wrap') as HTMLDetailsElement).open = lsGet('key.mset') === '1';

// crew mode + failover (top bar)
document.querySelectorAll<HTMLButtonElement>('#mode-seg [data-mode]').forEach((b) =>
  b.addEventListener('click', async () => {
    if (!settings || mode === 'demo') return;
    settings = await api.saveSettings({ crewMode: b.dataset.mode as CrewMode });
    applySettings();
  }),
);
$('failover').addEventListener('change', async (e) => {
  if (!settings || mode === 'demo') return;
  settings = await api.saveSettings({ failover: (e.target as HTMLInputElement).checked });
  applySettings();
});

// ------------------------------------------------------------------ mission header

const STATUS_TEXT: Record<MissionInfo['status'], string> = {
  active: 'In progress',
  pending: 'Ready to apply',
  applied: 'Applied',
  discarded: 'Discarded',
  rejected: 'Review: changes requested',
  conflict: 'Conflict',
};

$('mission-head').innerHTML = `
  <div class="mh-info" id="mh-info"></div>
  <div class="mh-actions">
    <span id="mh-btns"></span>
    <select id="replay-pick" class="rp-pick" aria-label="Replay a recorded mission" disabled><option value="">Replay…</option></select>
  </div>`;

function renderMissionHead(): void {
  if (mode === 'replay') return;
  const info = $('mh-info');
  const btns = $('mh-btns');
  const m = mission;
  if (!m) {
    const off = settings && !settings.mission.checkpoints;
    if (mode === 'demo') {
      info.innerHTML = '<span class="mh-title dim">Mission starting…</span>';
      btns.innerHTML = '';
      return;
    }
    info.innerHTML = `<span class="mh-title dim">No active mission</span><span class="mh-hint">${
      off ? 'Git checkpoints are off — turn them on in Mission settings.' : 'Send a task to start one. Checkpoints need the folder to be a git repository.'
    }</span><button class="btn small" data-act="init" title="Make this folder a git repository (with a first commit) so missions can checkpoint">INIT GIT</button>`;
    btns.innerHTML = '';
    return;
  }
  const open = m.status === 'active' || m.status === 'pending' || m.status === 'rejected' || m.status === 'conflict';
  const n = m.checkpoints.length;
  const rv = m.review;
  info.innerHTML = `
    <span class="mh-title" title="${esc(m.title)}">${esc(m.title || 'Mission')}</span>
    <span class="mh-status mb-${m.status}">${STATUS_TEXT[m.status]}</span>
    <span class="branch" title="${esc(m.worktree)}">⎇ ${esc(m.branch)}</span>
    <span class="mh-n">${n} checkpoint${n === 1 ? '' : 's'}</span>
    ${rv ? `<span class="mh-review ${rv.approved ? 'ok' : 'bad'}" title="${esc(rv.findings || '')}">${rv.approved ? '✓ approved' : '✕ changes requested'} · ${esc(rv.reviewer.split(' · ')[0])}${rv.rounds > 1 ? ` · ${rv.rounds} rounds` : ''}</span>` : ''}
    ${m.message ? `<span class="mh-msg" title="${esc(m.message)}">${esc(m.message)}</span>` : ''}`;
  const dis = running ? 'disabled' : '';
  btns.innerHTML = open
    ? `${n ? `<button class="btn small" data-act="undo" ${dis} title="Undo everything this mission did">↺ UNDO ALL</button>` : ''}
       <button class="btn small danger" data-act="discard" ${dis}>DISCARD</button>
       <button class="btn small primary" data-act="apply" ${dis}>${m.status === 'rejected' ? 'APPLY ANYWAY' : 'APPLY'}</button>`
    : '';
}

$('mission-head').addEventListener('click', async (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
  if (!b || b.disabled) return;
  if (mode === 'demo') return note('This is a demo mission — there is nothing to apply, discard or undo.');
  switch (b.dataset.act) {
    case 'init': {
      b.disabled = true;
      const r = await api.initGit();
      b.disabled = false;
      note(r.message, !r.ok);
      void loadMission();
      break;
    }
    case 'apply': {
      const r = await api.applyMission();
      note(r.message, !r.ok);
      break;
    }
    case 'discard':
      if (confirm('Throw this mission away? Your folder stays as it is.')) await api.discardMission();
      break;
    case 'undo':
      void rollback('start');
      break;
  }
});

async function rollback(sha: string): Promise<void> {
  if (running) return note('Stop the current mission before rolling back.', true);
  if (mode === 'demo') return note('This is a demo mission — there is nothing to roll back.');
  if (!confirm(sha === 'start' ? 'Undo everything this mission did?' : 'Undo every step after this checkpoint?')) return;
  await api.rollbackMission(sha);
}
view.onRollback = (sha) => void rollback(sha);

async function loadMission(): Promise<void> {
  if (mode === 'demo') return;
  mission = await api.getMission();
  syncMission();
}

function syncMission(): void {
  if (mission) model.setCheckpoints(mission.checkpoints);
  renderMissionHead();
  renderTop();
  renderProjects();
}

// ------------------------------------------------------------------ diff pane

let selectedCp: { sha: string; label: string; author: string } | null = null;
let diffTimer = 0;
let diffSeq = 0;

function refreshDiff(now = false): void {
  clearTimeout(diffTimer);
  if (mode === 'replay' || selectedCp) return;
  diffTimer = window.setTimeout(() => void doRefreshDiff(), now ? 0 : 1000);
}
async function doRefreshDiff(): Promise<void> {
  if (mode === 'replay' || selectedCp) return;
  const seq = ++diffSeq;
  let r: { diff: string } | null = null;
  if (mode === 'demo') r = mission?.checkpoints.length ? { diff: demoDiffUpTo(mission.checkpoints.length) } : null;
  else {
    try {
      r = await api.missionDiff();
    } catch {
      r = null;
    }
  }
  if (seq !== diffSeq || selectedCp) return;
  diff.show(r, 'All changes');
}

async function showCheckpointDiff(cp: { sha: string; label: string; author: string }): Promise<void> {
  const seq = ++diffSeq;
  $('diff-head').hidden = false;
  const title = `Checkpoint · ${cp.label} · ${cp.author}`;
  let r: { diff: string } | null;
  if (mode === 'demo') {
    const i = DEMO_DIFFS.findIndex((_, k) => demoSha(k) === cp.sha);
    r = i >= 0 ? { diff: DEMO_DIFFS[i].diff } : null;
  } else {
    try {
      r = await api.checkpointDiff(cp.sha);
    } catch {
      r = null;
    }
  }
  if (seq !== diffSeq || selectedCp?.sha !== cp.sha) return;
  diff.show(r, title);
}

function backToAll(): void {
  selectedCp = null;
  $('diff-head').hidden = true;
  view.selected = null;
  view.render();
  refreshDiff(true);
}
$('diff-back').addEventListener('click', backToAll);

view.onSelect = (n: TlNode | null) => {
  clearHl();
  if (n && n.kind === 'checkpoint' && n.sha) {
    const c = mission?.checkpoints.find((x) => x.sha === n.sha);
    selectedCp = { sha: n.sha, label: c?.message ?? n.label, author: (c?.author ?? n.detail?.split(' · ').slice(1).join(' · ') ?? '').replace(/^KEY · /, '') };
    void showCheckpointDiff(selectedCp);
    return;
  }
  if (selectedCp) {
    selectedCp = null;
    $('diff-head').hidden = true;
    refreshDiff(true);
  }
  if (n) jumpToEntry(n.t);
};

// ---- split pane
const split = $('split');
function setRatio(r: number): void {
  r = Math.max(0.25, Math.min(0.78, r));
  split.style.gridTemplateColumns = `minmax(0, ${r}fr) 7px minmax(0, ${1 - r}fr)`;
  split.dataset.ratio = String(r);
}
{
  const saved = Number(lsGet('key.split'));
  setRatio(saved > 0 && saved < 1 ? saved : 0.58);
  const div = $('divider');
  div.tabIndex = 0;
  div.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    div.setPointerCapture(ev.pointerId);
    div.classList.add('drag');
    const rect = split.getBoundingClientRect();
    const move = (e: PointerEvent) => setRatio((e.clientX - rect.left) / rect.width);
    const up = () => {
      div.classList.remove('drag');
      div.removeEventListener('pointermove', move);
      div.removeEventListener('pointerup', up);
      lsSet('key.split', split.dataset.ratio ?? '0.58');
    };
    div.addEventListener('pointermove', move);
    div.addEventListener('pointerup', up);
  });
  div.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    setRatio(Number(split.dataset.ratio) + (ev.key === 'ArrowLeft' ? -0.03 : 0.03));
    lsSet('key.split', split.dataset.ratio ?? '0.58');
  });
}

// ------------------------------------------------------------------ replay (on the timeline)

const rpBar = $('replay-bar');
const rp = {
  frames: [] as ReplayFrame[],
  summary: null as ReplaySummary | null,
  base: 0,
  t: 0,
  shown: 0,
  playing: false,
  speed: 4,
  last: 0,
  entries: [] as HTMLElement[],
};
let replays: ReplaySummary[] = [];
let sfxBefore = true;

const rpDuration = () => Math.max(1, rp.summary?.durationMs || rp.frames[rp.frames.length - 1]?.t || 1);
const fmtClock = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

async function refreshReplays(): Promise<void> {
  const pick = $<HTMLSelectElement>('replay-pick');
  try {
    replays = mode === 'demo' ? [] : await api.listReplays();
  } catch {
    replays = [];
  }
  pick.innerHTML =
    '<option value="">Replay…</option>' +
    replays
      .map((r) => `<option value="${esc(r.id)}">${esc(new Date(r.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${esc(r.title.slice(0, 40))} · ${fmtDuration(r.durationMs)}${r.status === 'ok' ? '' : ` · ${esc(r.status)}`}</option>`)
      .join('');
  pick.disabled = replays.length === 0;
  pick.title = replays.length ? 'Scrub back through a recorded mission on the timeline' : 'No recorded missions in this project yet';
}
$('replay-pick').addEventListener('change', (e) => {
  const sel = e.target as HTMLSelectElement;
  const id = sel.value;
  sel.value = '';
  if (id) void startReplay(id);
});

async function startReplay(id: string): Promise<void> {
  if (running) return note('Replay is available when the crew is idle.', true);
  const r = await api.loadReplay(id);
  if (!r) return;
  pauseReplay();
  if (mode !== 'replay') {
    sfxBefore = sfx.enabled;
    sfx.enabled = false;
    prompter.cancelAll();
  }
  mode = 'replay';
  document.body.classList.add('replaying');
  rpBar.hidden = false;
  clearTimeout(diffTimer);
  selectedCp = null;
  $('diff-head').hidden = true;
  // rebuild the timeline and transcript from the recording
  tools.clear();
  feed.innerHTML = '';
  clearHl();
  renderTodos([]);
  resetTimeline();
  rp.summary = r.summary;
  rp.frames = r.frames;
  rp.base = r.summary.startedAt;
  for (const f of r.frames) handle(f.e, rp.base + f.t);
  rp.entries = Array.from(feed.children) as HTMLElement[];
  rp.shown = rp.entries.length;
  $('rp-title').textContent = r.summary.title;
  $('mh-info').innerHTML = `<span class="mh-title">Replay</span><span class="mh-status mb-active">${esc(r.summary.title.slice(0, 80))}</span><span class="mh-n">${new Date(r.summary.startedAt).toLocaleString()}</span>`;
  $('mh-btns').innerHTML = '';
  diff.show(null, 'Replay');
  rp.t = rpDuration();
  seekReplay(0);
  playReplay();
}

function seekReplay(t: number): void {
  t = Math.max(0, Math.min(rpDuration(), t));
  rp.t = t;
  const at = rp.base + t;
  view.setPlayhead(at);
  // dim what hasn't happened yet in the transcript
  const els = rp.entries;
  let n = rp.shown;
  while (n > 0 && Number(els[n - 1].dataset.t) > at) els[--n].classList.add('future');
  while (n < els.length && Number(els[n].dataset.t) <= at) els[n++].classList.remove('future');
  rp.shown = n;
  if (rp.playing && n > 0) els[n - 1].scrollIntoView({ block: 'nearest' });
  rpBar.querySelector<HTMLInputElement>('.rp-slider')!.value = String(Math.round((t / rpDuration()) * 1000));
  rpBar.querySelector('.rp-time')!.textContent = `${fmtClock(t)} / ${fmtClock(rpDuration())}`;
}

function playReplay(): void {
  if (!rp.frames.length) return;
  if (rp.t >= rpDuration()) seekReplay(0);
  rp.playing = true;
  rp.last = performance.now();
  rpBar.querySelector('[data-act="play"]')!.textContent = '❚❚';
  const tick = (now: number) => {
    if (!rp.playing || mode !== 'replay') return;
    seekReplay(rp.t + (now - rp.last) * rp.speed);
    rp.last = now;
    if (rp.t >= rpDuration()) return pauseReplay();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function pauseReplay(): void {
  rp.playing = false;
  const b = rpBar.querySelector('[data-act="play"]');
  if (b) b.textContent = '▶';
}

function exitReplay(silent = false): void {
  if (mode !== 'replay') return;
  pauseReplay();
  mode = 'live';
  sfx.enabled = sfxBefore;
  document.body.classList.remove('replaying');
  rpBar.hidden = true;
  rp.frames = [];
  rp.entries = [];
  feed.innerHTML = '';
  renderTodos([]);
  resetTimeline();
  setStatus('idle');
  if (!silent) note('Back to live.');
  void loadMission().then(() => refreshDiff(true));
}

rpBar.querySelector('[data-act="play"]')!.addEventListener('click', () => (rp.playing ? pauseReplay() : playReplay()));
rpBar.querySelector('[data-act="live"]')!.addEventListener('click', () => exitReplay());
rpBar.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) =>
  b.addEventListener('click', () => {
    rp.speed = Number(b.dataset.speed);
    rpBar.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
  }),
);
rpBar.querySelector<HTMLInputElement>('.rp-slider')!.addEventListener('input', (e) => {
  pauseReplay();
  seekReplay((Number((e.target as HTMLInputElement).value) / 1000) * rpDuration());
});

// ------------------------------------------------------------------ voice

function speak(text: string): void {
  if (!settings?.voice || mode === 'replay' || !('speechSynthesis' in window)) return;
  const say = plain(text).slice(0, 420);
  if (!say) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(say);
  const voices = speechSynthesis.getVoices();
  u.voice = voices.find((v) => /en-GB/i.test(v.lang) && /male|daniel|arthur|george/i.test(v.name)) ?? voices.find((v) => /en-GB/i.test(v.lang)) ?? null;
  u.rate = 1.02;
  u.pitch = 0.95;
  speechSynthesis.speak(u);
}

// ------------------------------------------------------------------ event handling

/** Events that only make sense live, not while scrubbing a recording. */
const LIVE_ONLY = new Set<HudEvent['kind']>(['session', 'status', 'permission_request', 'permission_cancelled', 'crew', 'remote', 'project', 'update', 'login_url', 'mission', 'spend']);

function handle(e: HudEvent, t = Date.now()): void {
  const replaying = mode === 'replay';
  model.push(e, t); // the timeline builds itself from the same stream (ignores kinds it has no node for)
  if (replaying && LIVE_ONLY.has(e.kind)) return;
  switch (e.kind) {
    case 'session': {
      if (mode === 'demo') demoName = e.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'project';
      setCwdText(e.cwd);
      renderTop();
      return;
    }
    case 'status':
      if (e.state === 'running' && !running) lastOutcome = null;
      if (e.state === 'idle') setStatus(lastOutcome ?? 'idle', e.note);
      else setStatus(e.state);
      if (e.state !== 'waiting' && e.state !== 'running') prompter.cancelAll();
      return;
    case 'thinking':
      return;
    case 'text': {
      const who = whoOf(e);
      const sub = e.agentId !== ROOT_AGENT;
      addEntry(entry('say' + (sub ? ' sub' : ''), `<div class="who">${chip(who)}</div><div class="txt">${md(e.text)}</div>`, t));
      return;
    }
    case 'tool_start': {
      const sub = e.agentId !== ROOT_AGENT;
      const summary = inputSummary(e.name, e.input) || e.target.detail || e.target.label;
      const el = entry(
        'tool' + (sub ? ' sub' : ''),
        `<div class="trow">${chip(whoOf(e))}<span class="ico">${OP_ICON[e.op]}</span><span class="name">${esc(e.name.replace(/^mcp__/, ''))}</span><span class="tgt" title="${esc(summary)}">${esc(
          e.target.kind === 'file' && e.name !== 'Bash' ? e.target.key : summary,
        )}</span><span class="st run"></span></div><div class="details"><pre>${esc(JSON.stringify(e.input, null, 2).slice(0, 3000))}</pre></div>`,
        t,
      );
      el.style.setProperty('--op', OP_COLOR[e.op]);
      el.addEventListener('click', () => el.classList.toggle('open'));
      addEntry(el);
      if (!replaying) sfx.tick();
      tools.set(e.id, { el });
      return;
    }
    case 'tool_end': {
      const tr = tools.get(e.id);
      if (!tr) return;
      tools.delete(e.id);
      const st = tr.el.querySelector('.st')!;
      st.className = 'st ' + (e.isError ? 'err' : 'ok');
      st.textContent = e.isError ? '✕' : '✓';
      if (e.summary) tr.el.querySelector('.details')!.insertAdjacentHTML('beforeend', `<pre>${esc(e.summary.slice(0, 3000))}</pre>`);
      if (e.isError && !replaying) sfx.error();
      if (!replaying) refreshDiff();
      return;
    }
    case 'agent_spawn': {
      const label = e.subagentType === 'CREW' || e.subagentType === 'REVIEW' ? e.description : (e.subagentType ? e.subagentType + ' · ' : '') + e.description;
      agentNames.set(e.id, label.slice(0, 48));
      return;
    }
    case 'todos':
      renderTodos(e.todos);
      return;
    case 'result': {
      const billing = mode === 'demo' ? 'api' : providerInfo().billing;
      if (!replaying) {
        if (billing === 'api') totals.cost += e.costUsd;
        totals.inTok += e.inputTokens;
        totals.outTok += e.outputTokens;
      }
      const shown = billing === 'metered' && spendKnown ? ' · ' + costText(totals.cost, billing, 3) + ' so far' : '';
      addEntry(
        entry(
          'report' + (e.success ? '' : ' fail'),
          `<div class="who">${e.success ? 'Mission report' : 'Mission failed'}</div><div class="stats">${fmtDuration(e.durationMs)} · ${e.turns} turns · ${fmtTokens(
            e.inputTokens + e.outputTokens,
          )} tokens${billing === 'api' ? ' · ' + costText(e.costUsd, billing, 3) : billing === 'external' ? '' : billing === 'metered' ? shown : ' · ' + costText(0, billing)}</div>`,
          t,
        ),
      );
      if (replaying) return;
      if (e.success) {
        sfx.done();
        speak(e.text);
      } else {
        sfx.error();
        if (e.text) addEntry(entry('err', esc(e.text), t));
      }
      lastOutcome = e.success ? 'done' : 'error';
      updateMeter();
      void refreshReplays();
      refreshDiff();
      return;
    }
    case 'error':
      addEntry(entry('err', esc(e.message), t));
      if (!replaying) sfx.error();
      return;
    case 'permission_request':
      prompter.push(e);
      return;
    case 'permission_cancelled':
      prompter.cancel(e.requestId);
      return;
    case 'crew': {
      crewMembers = e.members;
      crewActive = e.activeId;
      crewMode = e.mode;
      const lead = leadStatus();
      agentNames.set(ROOT_AGENT, lead?.name.split(' · ')[0] ?? 'KEY');
      renderCrew();
      updateMeter();
      return;
    }
    case 'handoff':
      addEntry(entry('handoff', `<div class="who">Handoff</div>${esc(e.from)} is ${esc(e.reason)} → <strong>${esc(e.to)}</strong> takes over with the full mission context.`, t));
      if (!replaying) sfx.alert();
      return;
    case 'operator':
      addEntry(entry('user', `<div class="who"><span class="mchip you">YOU</span>${e.source === 'phone' ? '<span class="via">via phone</span>' : ''}</div><div class="txt">${esc(e.text)}</div>`, t));
      if (e.source === 'phone' && !replaying) sfx.engage();
      return;
    case 'remote':
      phoneClients = e.clients;
      renderPhoneButton();
      return;
    case 'project':
      void (async () => {
        if (mode === 'replay') exitReplay(true);
        const next = await api.getSettings();
        await enterProject(next, `Switched to ${next.projects.find((p) => p.id === next.activeProjectId)?.name ?? 'project'} from the phone`);
      })();
      return;
    case 'notice':
      addEntry(entry('note', esc(e.message.slice(0, 200)), t));
      return;
    case 'login_url': {
      const line = document.getElementById('f-gpt-status');
      if (line) line.innerHTML = `Finish signing in on OpenAI’s page in your browser… <a href="${esc(e.url)}" target="_blank" rel="noopener">Didn’t open? Click here.</a>`;
      return;
    }
    case 'update': {
      const b = $<HTMLAnchorElement>('btn-update');
      b.href = e.url;
      b.textContent = `UPDATE · v${e.version}`;
      b.title = `KEY ${e.version} is out — open the download page`;
      b.hidden = false;
      note(`KEY ${e.version} is available — click UPDATE in the top bar.`);
      return;
    }
    case 'mission':
      if (mode === 'replay') {
        if (e.projectId === settings?.activeProjectId) mission = e.mission;
        return;
      }
      if (mode !== 'demo' && e.projectId !== settings?.activeProjectId) return;
      mission = e.mission;
      syncMission();
      refreshDiff();
      return;
    case 'review': {
      if (e.stage === 'start') {
        addEntry(entry('handoff', `<div class="who">Cross review${e.round > 1 ? ` · round ${e.round}` : ''}</div><strong>${esc(e.reviewer)}</strong> reviews ${esc(e.author)}’s changes before anything is applied.`, t));
      } else {
        const ok = e.approved === true;
        addEntry(
          entry(
            ok ? 'review ok' : 'review bad',
            `<div class="who">${ok ? '✓ Review approved' : e.approved === false ? '✕ Changes requested' : 'Review'} <span class="by">· ${esc(e.reviewer)}</span></div><div class="txt">${md((e.findings ?? '').slice(0, 2500) || (ok ? 'No problems found.' : ''))}</div>`,
            t,
          ),
        );
        if (!ok && !replaying) sfx.alert();
      }
      return;
    }
    case 'routed':
      addEntry(entry('handoff', `<div class="who">⚡ Routed · ${esc(e.category)}</div><strong>${esc(e.member)}</strong> — ${esc(e.reason)}`, t));
      return;
    case 'spend':
      totals.cost = e.amount;
      spendKnown = true;
      spendCurrency = e.currency;
      spendBalance = e.balance;
      updateMeter();
      return;
  }
}

api.onEvent((e) => {
  if (mode === 'replay' && (e.kind === 'operator' || e.kind === 'permission_request' || (e.kind === 'status' && e.state === 'running'))) exitReplay(true);
  if (mode === 'replay' && e.kind === 'mission' && e.projectId === settings?.activeProjectId) mission = e.mission;
  if (mode === 'live') handle(e);
});

// ------------------------------------------------------------------ commands

const promptEl = $<HTMLTextAreaElement>('prompt');
function autosize(): void {
  promptEl.style.height = 'auto';
  promptEl.style.height = Math.min(promptEl.scrollHeight, 140) + 'px';
}
promptEl.addEventListener('input', autosize);

function needsKey(): boolean {
  if (api.platform === 'browser' || !settings) return false;
  if (crewMembers.length) return !crewMembers.some((c) => c.member.enabled && c.ready);
  return !providerReady(settings).ok;
}

function submit(): void {
  const text = promptEl.value.trim();
  if (!text || running) return;
  if (needsKey()) {
    note('No crew member is set up yet. Open settings, connect a provider and add a model to your crew.', true);
    showSettings(false);
    return;
  }
  if (mode === 'replay') exitReplay(true);
  if (mode === 'demo') {
    mode = 'live';
    void resetWorkspace().then(() => loadMission());
  }
  mode = 'live';
  promptEl.value = '';
  autosize();
  // the task appears in the transcript when KEY echoes it back (so the phone sees it too)
  if (api.platform === 'browser') handle({ kind: 'operator', text, source: 'desktop' });
  sfx.engage();
  setStatus('running');
  void api.runTask(text);
}

function startDemo(): void {
  if (running) return;
  if (mode === 'replay') exitReplay(true);
  mode = 'demo';
  demoName = 'aurora';
  void resetWorkspace().then(() => {
    renderProjects();
    renderTop();
    sfx.engage();
    // Afterwards, put the real crew back in the CREW list.
    void demo.run('Add a dark mode toggle to the settings page and make sure the tests pass.').then(() => {
      if (api.platform !== 'browser') void api.refreshUsage();
    });
  });
}

function stop(): void {
  if (!running) return;
  prompter.cancelAll();
  if (mode === 'demo') demo.stop();
  else void api.stop();
  note('Abort signal sent.', true);
}

$('btn-send').addEventListener('click', submit);
$('btn-stop').addEventListener('click', stop);
$('chip-demo').addEventListener('click', startDemo);
$('chip-new').addEventListener('click', async () => {
  if (running) return;
  await api.newSession();
  if (mode === 'replay') exitReplay(true);
  mode = 'live';
  await resetWorkspace();
  setStatus('idle');
  note('New session — memory cleared.');
  void loadMission();
});
$('chip-folder').addEventListener('click', async () => {
  if (running) return;
  const p = await api.chooseFolder();
  if (!p) return;
  settings = await api.saveSettings({ cwd: p });
  applySettings();
  note('Working folder · ' + p);
  void loadMission();
});
$('btn-clear').addEventListener('click', () => (feed.innerHTML = ''));
$('btn-sound').addEventListener('click', () => {
  sfx.enabled = !sfx.enabled;
  $('btn-sound').classList.toggle('on', sfx.enabled);
  lsSet('key.sfx', sfx.enabled ? '1' : '0');
});
$('btn-voice').addEventListener('click', async () => {
  if (!settings) return;
  settings = await api.saveSettings({ voice: !settings.voice });
  applySettings();
  if (settings.voice) speak('Voice online.');
});
$('btn-settings').addEventListener('click', () => showSettings(false));

// ---- Phone Link
let phoneClients = 0;
let phoneOn = false;
function renderPhoneButton(): void {
  const b = $('btn-phone');
  b.classList.toggle('on', phoneOn);
  b.textContent = phoneClients ? `PHONE · ${phoneClients}` : 'PHONE';
  b.title = phoneOn ? `Phone Link on · ${phoneClients} phone${phoneClients === 1 ? '' : 's'} connected` : 'Control KEY from your phone';
}
$('btn-phone').addEventListener('click', () =>
  openPhoneLink(api, (info) => {
    phoneOn = info.enabled;
    phoneClients = info.clients;
    renderPhoneButton();
  }),
);
void api.getRemoteInfo().then((i) => {
  phoneOn = i.enabled;
  phoneClients = i.clients;
  renderPhoneButton();
});

promptEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});
document.addEventListener('keydown', (e) => {
  if (modalOpen()) return;
  const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes((document.activeElement as HTMLElement | null)?.tagName ?? '');
  if (mode === 'replay' && !typing && e.key === ' ') {
    e.preventDefault();
    if (rp.playing) pauseReplay();
    else playReplay();
  } else if (e.key === 'Escape') {
    if (mode === 'replay') exitReplay();
    else stop();
  } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    showSettings(false);
  } else if (!typing && e.key === '/') {
    e.preventDefault();
    promptEl.focus();
  }
});

function applySettings(): void {
  if (!settings) return;
  setCwdText(settings.cwd);
  $('btn-voice').classList.toggle('on', settings.voice);
  if (mode === 'live') crewMode = settings.crewMode;
  // Without the desktop app there are no crew events: seat the crew from settings.
  if (api.platform === 'browser' && mode === 'live') {
    crewMembers = settings.crew.map((m) => ({
      member: m,
      name: memberName(settings!, m),
      ready: true,
      usage: {},
      role: m.id === settings!.advisorId ? 'advisor' : 'member',
      state: 'idle',
    }));
    renderCrew();
  }
  renderProjects();
  renderTop();
  renderMissionHead();
  renderMissionSettingsPanel();
  updateMeter();
}

function showSettings(welcome: boolean): void {
  if (!settings) return;
  openSettings(api, settings, {
    welcome,
    onSaved: (s) => {
      const folderChanged = s.cwd !== settings?.cwd;
      settings = s;
      applySettings();
      if (folderChanged) void loadMission();
    },
    onDemo: welcome || needsKey() ? startDemo : undefined,
  });
}

// ------------------------------------------------------------------ boot

async function boot(): Promise<void> {
  sfx.enabled = lsGet('key.sfx') !== '0';
  $('btn-sound').classList.toggle('on', sfx.enabled);
  settings = await api.getSettings();
  applySettings();
  await loadMission();
  void refreshReplays();
  setStatus('idle');
  updateMeter();
  updateTlEmpty();

  const fast = params.has('demo') || params.has('noboot');
  await new Promise((r) => setTimeout(r, fast ? 30 : 700));
  $('boot').classList.add('gone');
  setTimeout(() => $('boot').remove(), 600);

  const hasProjects = (settings?.projects.length ?? 0) > 0;
  if (params.has('demo')) startDemo();
  else if (!hasProjects) void offerPort();
  else if (needsKey()) showSettings(true);
  else promptEl.focus();
}

void boot();
