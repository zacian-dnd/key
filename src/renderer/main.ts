import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/800.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/jetbrains-mono/400.css';
import {
  activeModel,
  engineFor,
  modelLabel,
  PROVIDERS,
  providerReady,
  relPath,
  ROOT_AGENT,
  type HudEvent,
  type PermissionDecision,
  type ProviderInfo,
  type PublicSettings,
  type TodoItem,
  type ToolOp,
} from '../shared/events';
import { memberName, usageText, type CrewMode, type CrewStatus } from '../shared/crew';
import { getApi } from './api';
import { DemoRunner } from '../shared/demo';
import { esc, fmtDuration, fmtTokens, inputSummary, md, plain } from './hud/format';
import { modalOpen, openSettings, PermissionPrompter } from './hud/modals';
import { Sfx } from './hud/sfx';
import { OP_COLORS, type Body } from './scene/system';
import { Universe } from './scene/universe';
import { PROVIDER_COLORS } from './scene/procedural';
import { loadModels } from './scene/models';
import { renderStation, type StationCtx } from './hud/station';
import { openPhoneLink } from './hud/phone';
import { openSkills } from './hud/skills';
import { openPort, toolList } from './hud/port';
import type { SeatRef } from './scene/bridge';
import { ReplayBar, renderMissionPanel, renderShipSystems, renderTrackRecord } from './hud/missions';
import type { MissionInfo } from '../shared/missions';

// ------------------------------------------------------------------ setup

const api = getApi();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
document.body.classList.add(api.platform === 'darwin' ? 'mac' : api.platform === 'win32' ? 'win' : 'other');

// Blender models (if any were dropped into /models) must be ready before the scene is built.
const foundModels = await loadModels();
if (foundModels.length) console.info('KEY: using Blender models for', foundModels.join(', '));
const uni = new Universe($('stage'));
const sys = uni.system;
const sfx = new Sfx();
const params = new URLSearchParams(location.search);

let settings: PublicSettings | null = null;
let mode: 'live' | 'demo' | 'replay' = 'live';
let mission: MissionInfo | null = null;
let running = false;
let cwd = '';
let taskStart = 0;
let lastOutcome: 'done' | 'error' | null = null;
let totals = { cost: 0, inTok: 0, outTok: 0, tools: 0 };
const opCounts: Record<string, number> = {};
const agentNames = new Map<string, string>([[ROOT_AGENT, 'KEY']]);

interface ToolTrack {
  name: string;
  op: ToolOp;
  node: Body;
  agentId: string;
  el: HTMLDivElement;
  input: Record<string, unknown>;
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
let crewMembers: CrewStatus[] = [];
let crewActive: string | null = null;
let crewMode: CrewMode = 'single';
let spendCurrency = 'USD';
let spendKnown = false;
let spendBalance: number | undefined;
function money(amount: number, currency: string, digits = 2): string {
  const sym = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency + ' ';
  return sym + amount.toFixed(amount > 0 && amount < 0.1 ? 4 : digits);
}
function costText(usd: number, billing: ProviderInfo['billing'], digits = 2): string {
  if (billing === 'api') return '$' + usd.toFixed(digits);
  if (billing === 'metered') return money(usd, spendCurrency, digits);
  return billing === 'plan' ? 'PLAN' : billing === 'free' ? 'FREE' : 'BILLED BY PROVIDER';
}

function shortPath(p: string, n = 44): string {
  return p.length > n ? '…' + p.slice(-(n - 1)) : p;
}
function setCwdText(p: string): void {
  $('cwd-text').textContent = shortPath(p);
  $('chip-folder').title = p + ' — click to change';
}

const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');
const opColor = (op: ToolOp | 'error') => hex(OP_COLORS[op]);
const OP_ICON: Record<ToolOp, string> = { read: '◇', write: '◆', search: '⌕', exec: '▮', fetch: '◎', plan: '☰', spawn: '✦', other: '•' };
const OP_LABEL: Record<ToolOp, string> = { read: 'READ', write: 'WRITE', search: 'SCAN', exec: 'EXEC', fetch: 'NET', plan: 'PLAN', spawn: 'AGENT', other: 'TOOL' };

// ------------------------------------------------------------------ feed

const feed = $('feed');
let lastThinkEl: HTMLElement | null = null;

function addFeed(el: HTMLElement): void {
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  feed.appendChild(el);
  while (feed.childElementCount > 700) feed.firstElementChild?.remove();
  if (nearBottom) feed.scrollTop = feed.scrollHeight;
  if (!el.classList.contains('think')) lastThinkEl = null;
}

function feedEl(cls: string, html: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'ev ' + cls;
  d.innerHTML = html;
  return d;
}

function agentLabel(id: string): string {
  return agentNames.get(id) ?? 'SUBAGENT';
}

// ------------------------------------------------------------------ status / telemetry

type UiState = 'idle' | 'running' | 'waiting' | 'error' | 'done';
function setStatus(s: UiState, note?: string): void {
  const chip = $('status-chip');
  chip.className = 'status-chip ' + s;
  $('status-text').textContent = note ?? { idle: 'STANDBY', running: 'ENGAGED', waiting: 'AWAITING AUTH', error: 'FAULT', done: 'MISSION COMPLETE' }[s];
  sys.setLeadState(s === 'idle' ? 'idle' : s);
  const busy = s === 'running' || s === 'waiting';
  uni.galaxy.setRunning(busy ? settings?.activeProjectId ?? null : null);
  if (busy && !running) taskStart = Date.now();
  const changed = running !== busy;
  running = busy;
  $('btn-stop').hidden = !busy;
  $('btn-send').hidden = busy;
  if (changed) renderMission();
}

function updateTelemetry(): void {
  const st = sys.stats();
  $('t-tools').textContent = String(totals.tools);
  $('t-files').textContent = String(st.files);
  $('t-written').textContent = String(st.written);
  $('t-cmds').textContent = String(opCounts.exec ?? 0);
  $('t-agents').textContent = String(opCounts.spawn ?? 0);
  $('t-tokens').textContent = fmtTokens(totals.inTok + totals.outTok);
  const billing = mode === 'demo' ? 'api' : providerInfo().billing;
  const lead = leadStatus();
  const planLeft = billing === 'plan' ? lead?.usage.leftPct : undefined;
  $('t-cost-k').textContent = billing === 'plan' ? 'PLAN LEFT' : billing === 'free' ? 'COST' : 'COST';
  $('t-cost').textContent =
    billing === 'plan'
      ? planLeft !== undefined
        ? `${Math.round(planLeft)}%`
        : '—'
      : billing === 'external' || (billing === 'metered' && !spendKnown)
        ? '—'
        : costText(totals.cost, billing);
  $('t-cost').title =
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
        : '';
  const max = Math.max(1, ...Object.values(opCounts));
  const ops: ToolOp[] = ['read', 'search', 'write', 'exec', 'fetch', 'spawn'];
  $('op-bars').innerHTML = ops
    .map(
      (op) =>
        `<div class="bar" style="--op:${opColor(op)}"><span>${OP_LABEL[op]}</span><div class="track"><div class="fill" style="width:${((opCounts[op] ?? 0) / max) * 100}%"></div></div><span class="n">${opCounts[op] ?? 0}</span></div>`,
    )
    .join('');
}

setInterval(() => {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString([], { hour12: false });
  if (running) $('t-elapsed').textContent = fmtDuration(Date.now() - taskStart);
}, 500);

function renderTodos(todos: TodoItem[]): void {
  const done = todos.filter((t) => t.status === 'completed').length;
  $('todo-count').textContent = todos.length ? `${done}/${todos.length}` : '';
  $('todos').innerHTML = todos.length
    ? todos
        .map((t) => `<li class="${t.status}"><span class="box"></span><span>${esc(t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content)}</span></li>`)
        .join('')
    : '<li class="empty">Awaiting orders.</li>';
}

// ------------------------------------------------------------------ inspector

const KIND_NAME: Record<string, string> = {
  sun: 'PROJECT STAR',
  planet: 'TOOL PLANET',
  mothership: 'CREW MOTHERSHIP · RIGHT-CLICK TO BOARD',
  ship: 'MINI SHIP',
  dir: 'DIRECTORY',
  file: 'FILE',
  command: 'SHELL COMMAND',
  web: 'NETWORK ENDPOINT',
  mcp: 'MCP SERVER',
  hub: 'SUBSYSTEM',
  other: 'TOOL',
};

function renderInspector(n: Body | null): void {
  $('btn-unlock').hidden = !n;
  if (!n) {
    $('inspector-body').innerHTML = '<div class="empty">Click any node in the map to inspect it.</div>';
    return;
  }
  const counts = Object.entries(n.counts)
    .map(([op, c]) => `<span style="--op:${opColor(op as ToolOp)}">${OP_LABEL[op as ToolOp] ?? op} ×${c}</span>`)
    .join('');
  const hist = n.history
    .slice(0, 8)
    .map((h) => {
      const col = h.status === 'error' ? opColor('error') : opColor(h.op);
      const st = h.status === 'running' ? '…' : h.status === 'error' ? '✕' : '✓';
      const sum = h.summary ? `<br>${esc(h.summary.split('\n').slice(0, 3).join(' ⏎ ').slice(0, 180))}` : '';
      const who = h.agent && n.kind !== 'ship' ? ` <span class="by">· ${esc(h.agent)}</span>` : '';
      return `<li style="--op:${col}"><span class="tl">${st} ${esc(h.tool)}</span>${who} ${esc(h.detail.slice(0, 120))}${sum}</li>`;
    })
    .join('');
  $('inspector-body').innerHTML = `
    <div class="insp-kind">${KIND_NAME[n.kind] ?? n.kind}${n.written ? ' · MODIFIED' : ''}${n.seen ? ' · DISCOVERED' : ''}</div>
    <div class="insp-title">${esc(n.label)}</div>
    <div class="insp-detail">${esc(n.detail)}</div>
    ${counts ? `<div class="insp-counts">${counts}</div>` : ''}
    ${hist ? `<ul class="insp-hist">${hist}</ul>` : '<div class="empty" style="padding:0">No direct activity yet.</div>'}`;
}

uni.onSelectBody = (n) => renderInspector(n);
$('btn-unlock').addEventListener('click', () => {
  sys.select(null);
  renderInspector(null);
});

function refreshInspectorFor(n: Body): void {
  if (sys.selected === n) renderInspector(n);
}

// ------------------------------------------------------------------ crew panel

function renderCrew(): void {
  $('crew-mode').textContent = crewMode === 'advisor' ? 'ADVISOR MODE' : crewMode === 'routed' ? '⚡ SMART ROUTING' : 'SINGLE + FAILOVER';
  const list = $('crew');
  if (!crewMembers.length) {
    list.innerHTML = '<li class="empty">No models yet — add some in CONFIG.</li>';
    return;
  }
  const lead = leadStatus();
  list.innerHTML = crewMembers
    .filter((c) => c.member.enabled)
    .map((c) => {
      const u = c.usage;
      const pct = u.leftPct;
      const bar =
        pct !== undefined
          ? `<div class="cm-bar ${c.state === 'exhausted' ? 'out' : pct < 20 ? 'low' : ''}"><i style="width:${Math.max(2, pct)}%"></i></div>`
          : '';
      const text = c.ready ? usageText(c.member.provider, u) : 'not set up';
      const role = c.role === 'advisor' && crewMode !== 'routed' ? (crewMode === 'advisor' ? 'ADVISOR' : 'LEAD') : '';
      return `<li class="crew-m ${c.state}${c === lead && running ? ' lead' : ''}" title="${esc(c.member.skills)}">
        <span class="dot"></span>
        <div><div class="cm-name">${c.role === 'advisor' ? '<span class="star">★</span> ' : ''}${esc(c.name)}${role ? `<span class="cm-role">${role}</span>` : ''}</div>
        <div class="cm-usage">${bar}${esc(text)}</div></div></li>`;
    })
    .join('');
  // The lead's mini ship wears its name and colour; the mothership shows who commands.
  const name = (lead?.name ?? 'KEY').toUpperCase();
  agentNames.set(ROOT_AGENT, name);
  if (lead) sys.leadColor.setHex(PROVIDER_COLORS[lead.member.provider] ?? 0x5fe9ff);
  const enabled = crewMembers.filter((c) => c.member.enabled).length;
  sys.setCrewLabel(`CREW · ${enabled} ${crewMode === 'advisor' ? '· ADVISOR MODE' : crewMode === 'routed' ? '· SMART ROUTING' : ''}`.trim());
  uni.bridge.setCrew(crewMembers, crewMode);
  if (stationRef) showStation(stationRef);
  if (lead && mode === 'live') {
    $('meta-engine').textContent = PROVIDERS.find((p) => p.id === lead.member.provider)?.short ?? '';
    $('meta-model').textContent = lead.name.split(' · ')[0];
  }
}

$('btn-usage').addEventListener('click', () => {
  $('crew').insertAdjacentHTML('afterbegin', '<li class="empty">Re-checking usage…</li>');
  void api.refreshUsage();
});

// ------------------------------------------------------------------ galaxy · system · bridge

function activeProject() {
  return settings?.projects.find((p) => p.id === settings?.activeProjectId) ?? null;
}

function syncGalaxy(): void {
  if (!settings) return;
  uni.galaxy.setSystems(
    settings.projects.map((p) => ({ id: p.id, name: p.name, detail: p.cwd, crew: p.crew.filter((m) => m.enabled).length, active: p.id === settings!.activeProjectId })),
  );
  const ap = activeProject();
  if (ap) sys.setProject(ap.name, ap.cwd);
  $('nav-system').textContent = ap ? ap.name.toUpperCase() : 'NO SYSTEM';
  $('galaxy-empty').hidden = settings.projects.length > 0;
  $('galaxy-count').textContent = settings.projects.length
    ? `${settings.projects.length} STAR SYSTEM${settings.projects.length === 1 ? '' : 'S'}`
    : 'EMPTY GALAXY';
}

uni.onViewChange = (v) => {
  document.querySelectorAll<HTMLButtonElement>('#nav [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v !== 'bridge') hideStation();
  else renderSystems();
  if (v !== 'system') replay.close();
};

uni.onEnterSystem = async (id) => {
  if (!settings) return;
  if (id !== settings.activeProjectId) {
    if (running) {
      addFeed(feedEl('err', 'Finish or stop the current mission before travelling to another star system.'));
      return;
    }
    settings = await api.selectProject(id);
    applySettings();
    void loadMission();
    resetMap();
    feed.innerHTML = '';
    addFeed(feedEl('think', `ENTERING ${esc(activeProject()?.name.toUpperCase() ?? 'SYSTEM')} · ${esc(activeProject()?.cwd ?? '')}`));
  }
  await uni.enterSystem(id);
};

async function addStarSystem(): Promise<void> {
  if (running) return;
  const next = await api.addProject();
  if (!next) return;
  settings = next;
  applySettings();
  void loadMission();
  resetMap();
  feed.innerHTML = '';
  const ap = activeProject();
  addFeed(feedEl('think', `NEW STAR SYSTEM · ${esc(ap?.name.toUpperCase() ?? '')} · ${esc(ap?.cwd ?? '')}`));
  sfx.engage();
  if (ap) await uni.enterSystem(ap.id);
}

// ---- port projects from Claude Code, Codex, Cursor, VS Code…
function portProjects(): void {
  if (running) {
    addFeed(feedEl('err', 'Finish or stop the current mission before porting projects.'));
    return;
  }
  openPort(api, (next) => {
    if (!next) return;
    const had = settings?.activeProjectId;
    settings = next;
    applySettings();
    $('galaxy-port').hidden = true;
    if (had !== next.activeProjectId) {
      void loadMission();
      resetMap();
    }
    addFeed(feedEl('think', `PORT COMPLETE · ${next.projects.length} STAR SYSTEM${next.projects.length === 1 ? '' : 'S'} IN THE GALAXY`));
    sfx.engage();
    void uni.toGalaxy(next.activeProjectId || null);
  });
}

/** Empty galaxy on first run: offer the projects other tools already know about. */
async function offerPort(): Promise<void> {
  try {
    const scan = await api.scanForeignProjects();
    const n = scan.projects.filter((p) => !p.inKey).length;
    if (!n || (settings?.projects.length ?? 0) > 0) return;
    $('galaxy-port-text').innerHTML = `Found <strong>${n} project${n === 1 ? '' : 's'}</strong> you worked on with ${esc(toolList(scan))}.`;
    $('galaxy-port').hidden = false;
  } catch {
    /* scanning is a nicety */
  }
}

$('btn-port').addEventListener('click', portProjects);
$('btn-port-2').addEventListener('click', portProjects);
$('btn-skills').addEventListener('click', () => openSkills(api, (m) => addFeed(feedEl('think', esc(m.toUpperCase())))));
$('btn-add-system').addEventListener('click', () => void addStarSystem());
$('btn-add-system-2').addEventListener('click', () => void addStarSystem());
document.querySelectorAll<HTMLButtonElement>('#nav [data-view]').forEach((b) =>
  b.addEventListener('click', () => {
    const v = b.dataset.view;
    const id = settings?.activeProjectId ?? null;
    if (v === 'galaxy') void uni.toGalaxy(id);
    else if (v === 'system') {
      if (!id && mode !== 'demo') return;
      if (uni.view === 'bridge') void uni.exitBridge();
      else if (uni.view === 'galaxy') void uni.enterSystem(id);
    } else if (v === 'bridge') {
      if (uni.view === 'galaxy' && id) void uni.enterSystem(id).then(() => uni.board());
      else void uni.board();
    }
  }),
);
$('btn-exit-bridge').addEventListener('click', () => void uni.exitBridge());

// ---- bridge stations: click a seat to edit what that model does
let stationRef: SeatRef | null = null;

function stationCtx(): StationCtx {
  return {
    settings: settings!,
    members: crewMembers,
    mode: crewMode,
    save: async (patch) => {
      if (mode === 'demo') {
        addFeed(feedEl('think', 'DEMO CREW · CHANGES ARE NOT SAVED'));
        return;
      }
      settings = await api.saveSettings(patch);
      applySettings();
    },
    close: () => {
      uni.bridge.selected = null;
      hideStation();
    },
    track: (el, m) => void renderTrackRecord(el, api, settings!, m),
  };
}

function showStation(ref: SeatRef): void {
  if (!settings) return;
  stationRef = ref;
  $('station').hidden = false;
  renderStation($('station'), ref, stationCtx());
}

function hideStation(): void {
  stationRef = null;
  $('station').hidden = true;
}

uni.onSeat = (ref) => (ref ? showStation(ref) : hideStation());

// ---- SHIP SYSTEMS (bridge) and the MISSION BRANCH panel
function renderSystems(): void {
  if (!settings) return;
  renderShipSystems($('systems'), {
    api,
    settings,
    save: async (patch) => {
      if (mode === 'demo') return;
      settings = await api.saveSettings(patch);
      applySettings();
    },
    note: (t) => addFeed(feedEl('think', esc(t.toUpperCase()))),
  });
}

function renderMission(): void {
  if (mode === 'replay') return;
  renderMissionPanel($('mission'), mission, {
    api,
    running: () => running,
    note: (t, err) => addFeed(feedEl(err ? 'err' : 'think', esc(err ? t : t.toUpperCase()))),
  });
}

async function loadMission(): Promise<void> {
  mission = await api.getMission();
  renderMission();
}

// ---- mission replay: scrub back through a recorded mission on the map
let sfxBefore = true;
const replay = new ReplayBar($('replay'), api, {
  reset: () => {
    resetMap();
    feed.innerHTML = '';
  },
  apply: (e) => handle(e),
  running: () => running,
  onMode: (on) => {
    if (on) {
      mode = 'replay';
      sfxBefore = sfx.enabled;
      sfx.enabled = false;
      prompter.cancelAll();
    } else {
      mode = 'live';
      sfx.enabled = sfxBefore;
      setStatus('idle');
      addFeed(feedEl('think', 'BACK TO LIVE'));
      void loadMission();
    }
    document.body.classList.toggle('replaying', on);
    $('chip-replay').classList.toggle('on', on);
  },
});
$('chip-replay').addEventListener('click', async () => {
  if (replay.active) return replay.close();
  if (running) return addFeed(feedEl('think', 'REPLAY IS AVAILABLE WHEN THE CREW IS IDLE'));
  if (mode === 'demo') return;
  uni.show('system');
  if (!(await replay.open())) addFeed(feedEl('think', 'NO RECORDED MISSIONS IN THIS STAR SYSTEM YET'));
});

function renderBridgeHeader(): void {
  const m = settings?.crewMode ?? crewMode;
  document.querySelectorAll<HTMLButtonElement>('#bridge-mode [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  ($('bridge-failover') as HTMLInputElement).checked = settings?.failover ?? true;
}
document.querySelectorAll<HTMLButtonElement>('#bridge-mode [data-mode]').forEach((b) =>
  b.addEventListener('click', async () => {
    if (!settings || mode === 'demo') return;
    settings = await api.saveSettings({ crewMode: b.dataset.mode as CrewMode });
    applySettings();
  }),
);
$('bridge-failover').addEventListener('change', async (e) => {
  if (!settings || mode === 'demo') return;
  settings = await api.saveSettings({ failover: (e.target as HTMLInputElement).checked });
  applySettings();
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

function looksLikePath(s: string): boolean {
  return s.length > 1 && s.length < 260 && !/\s{2,}/.test(s) && /[\\/]|\.[a-z0-9]{1,6}$/i.test(s) && !/^(Found|No files|Error)/i.test(s);
}

function discoverFiles(summary: string): void {
  let added = 0;
  for (const raw of summary.split('\n')) {
    if (added >= 80) break;
    let line = raw.trim();
    if (!line) continue;
    // grep "path:line:content" → path (keep Windows drive letters)
    const m = line.match(/^([a-zA-Z]:)?[^:]+/);
    if (m && line.includes(':')) line = m[0];
    if (!looksLikePath(line)) continue;
    const rel = relPath(line, cwd);
    if (rel.startsWith('~ext/') || rel === '.') continue;
    sys.addSeenFile(rel);
    added++;
  }
}

function handle(e: HudEvent): void {
  switch (e.kind) {
    case 'session': {
      cwd = e.cwd;
      $('meta-model').textContent = modelLabel(e.model);
      $('meta-mode').textContent = e.permissionMode;
      const name = e.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'project';
      sys.setProject(name, e.cwd);
      setCwdText(e.cwd);
      return;
    }
    case 'status':
      if (e.state === 'running' && !running) lastOutcome = null;
      if (e.state === 'idle') setStatus(lastOutcome ?? 'idle', e.note?.toUpperCase());
      else setStatus(e.state);
      if (e.state !== 'waiting' && e.state !== 'running') prompter.cancelAll();
      return;
    case 'thinking': {
      sys.thinking(e.agentId);
      if (!lastThinkEl) {
        const el = feedEl('think', `${esc(agentLabel(e.agentId))} · ANALYZING`);
        addFeed(el);
        lastThinkEl = el;
      }
      return;
    }
    case 'text': {
      const sub = e.agentId !== ROOT_AGENT;
      addFeed(feedEl('say' + (sub ? ' sub' : ''), `<div class="who">${esc(agentLabel(e.agentId))}</div><div class="txt">${md(e.text)}</div>`));
      sys.thinking(e.agentId);
      return;
    }
    case 'tool_start': {
      totals.tools++;
      opCounts[e.op] = (opCounts[e.op] ?? 0) + 1;
      const sub = e.agentId !== ROOT_AGENT;
      const color = OP_COLORS[e.op];
      const summary = inputSummary(e.name, e.input) || e.target.detail || e.target.label;
      const el = feedEl(
        'tool' + (sub ? ' sub' : ''),
        `<span class="ico">${OP_ICON[e.op]}</span><span class="name">${esc(e.name.replace(/^mcp__/, '').toUpperCase())}</span><span class="tgt" title="${esc(summary)}">${esc(
          e.target.kind === 'file' && e.name !== 'Bash' ? e.target.key : summary,
        )}</span><span class="st run"></span>${sub ? `<span class="agent-tag">↳ ${esc(agentLabel(e.agentId))}</span>` : ''}<div class="details"><pre>${esc(
          JSON.stringify(e.input, null, 2).slice(0, 3000),
        )}</pre></div>`,
      );
      el.style.setProperty('--op', hex(color));
      addFeed(el);

      void color;
      let node: Body;
      if (e.op === 'spawn') {
        node = sys.mothership; // the worker's ship launches with agent_spawn
        sys.kickMother(0.8);
      } else {
        // the agent's mini ship flies to the tool's planet (and beams to the file)
        node = sys.toolStart(e.id, e.agentId, agentLabel(e.agentId).split(' · ')[0], e.name, e.op, e.target, summary, () => {
          sfx.write();
          updateTelemetry();
        });
        refreshInspectorFor(node);
      }
      sfx.tick();
      el.addEventListener('click', () => {
        el.classList.toggle('open');
        sys.select(node);
        uni.focus(node);
        renderInspector(node);
      });
      tools.set(e.id, { name: e.name, op: e.op, node, agentId: e.agentId, el, input: e.input });
      updateTelemetry();
      return;
    }
    case 'tool_end': {
      const t = tools.get(e.id);
      if (!t) return;
      tools.delete(e.id);
      const st = t.el.querySelector('.st')!;
      st.className = 'st ' + (e.isError ? 'err' : 'ok');
      st.textContent = e.isError ? '✕' : '✓';
      if (e.summary) t.el.querySelector('.details')!.insertAdjacentHTML('beforeend', `<pre>${esc(e.summary.slice(0, 3000))}</pre>`);
      if (t.op === 'spawn') {
        sys.agentDone(e.id, e.isError); // the worker's ship flies home
      } else {
        sys.toolEnd(e.id, e.isError, e.summary);
        if (e.isError) sfx.error();
      }
      const cmd = typeof t.input.command === 'string' ? t.input.command.trim() : '';
      const shellSearch = t.name === 'Bash' && t.op === 'search' && !/^(ls|tree|du)\b/.test(cmd);
      if (!e.isError && (t.name === 'Glob' || t.name === 'Grep' || t.name === 'LS' || shellSearch)) discoverFiles(e.summary);
      refreshInspectorFor(t.node);
      updateTelemetry();
      return;
    }
    case 'agent_spawn': {
      const label = e.subagentType === 'CREW' ? e.description : (e.subagentType ? e.subagentType + ' · ' : '') + e.description;
      agentNames.set(e.id, label.toUpperCase().slice(0, e.subagentType === 'CREW' ? 48 : 34));
      // crew workers fly in their provider's colour; built-in subagents in violet
      const member = e.subagentType === 'CREW' ? crewMembers.find((c) => e.description.startsWith(c.name)) : undefined;
      const color = member ? PROVIDER_COLORS[member.member.provider] ?? 0xb48cff : OP_COLORS.spawn;
      // ship labels stay short: just the model (the full task is in the feed and inspector)
      sys.spawnAgent(e.id, e.parentId, (member ? member.name.split(' · ')[0] : agentNames.get(e.id)!).toUpperCase().slice(0, 28), color);
      const ship = sys.bodies.get('ship:' + e.id);
      const t = tools.get(e.id);
      if (t && ship) t.node = ship;
      updateTelemetry();
      return;
    }
    case 'todos':
      renderTodos(e.todos);
      return;
    case 'result': {
      const billing = mode === 'demo' ? 'api' : providerInfo().billing;
      if (billing === 'api') totals.cost += e.costUsd;
      const shown = billing === 'metered' && spendKnown ? ' · ' + costText(totals.cost, billing, 3) + ' so far' : '';
      totals.inTok += e.inputTokens;
      totals.outTok += e.outputTokens;
      addFeed(
        feedEl(
          'report' + (e.success ? '' : ' fail'),
          `<div class="who">${e.success ? 'MISSION REPORT' : 'MISSION FAILED'}</div><div class="stats">${fmtDuration(e.durationMs)} · ${e.turns} turns · ${fmtTokens(
            e.inputTokens + e.outputTokens,
          )} tokens${billing === 'api' ? ' · ' + costText(e.costUsd, billing, 3) : billing === 'external' ? '' : billing === 'metered' ? shown : ' · ' + costText(0, billing)}</div>`,
        ),
      );
      if (e.success) {
        sfx.done();
        speak(e.text);
      } else {
        sfx.error();
        if (e.text) addFeed(feedEl('err', esc(e.text)));
      }
      lastOutcome = e.success ? 'done' : 'error';
      updateTelemetry();
      return;
    }
    case 'error':
      addFeed(feedEl('err', esc(e.message)));
      sfx.error();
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
      renderCrew();
      updateTelemetry();
      return;
    }
    case 'handoff': {
      addFeed(feedEl('handoff', `<div class="who">HANDOFF</div>${esc(e.from)} is ${esc(e.reason)} → <strong>${esc(e.to)}</strong> takes over with the full mission context.`));
      sys.shock(sys.worldPos(sys.mothership), 0xffb547, 7);
      sys.flashBody(sys.mothership, 0xffb547);
      sys.kickMother(1.4);
      sfx.alert();
      return;
    }
    case 'operator':
      addFeed(feedEl('user', `<div class="who">OPERATOR${e.source === 'phone' ? ' · 📱 PHONE' : ''}</div>${esc(e.text)}`));
      if (e.source === 'phone') sfx.engage();
      return;
    case 'remote':
      phoneClients = e.clients;
      renderPhoneButton();
      return;
    case 'project':
      void (async () => {
        replay.close();
        settings = await api.getSettings();
        applySettings();
        void loadMission();
        resetMap();
        feed.innerHTML = '';
        addFeed(feedEl('think', `📱 SWITCHED TO ${esc(activeProject()?.name.toUpperCase() ?? '')} FROM THE PHONE`));
      })();
      return;
    case 'notice':
      addFeed(feedEl('think', esc(e.message.toUpperCase().slice(0, 140))));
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
      addFeed(feedEl('think', `KEY ${esc(e.version)} IS AVAILABLE · CLICK UPDATE IN THE TOP BAR`));
      return;
    }
    case 'mission':
      if (mode === 'replay' || e.projectId !== settings?.activeProjectId) return;
      mission = e.mission;
      renderMission();
      return;
    case 'review': {
      if (e.stage === 'start') {
        addFeed(feedEl('handoff', `<div class="who">CROSS REVIEW${e.round > 1 ? ` · ROUND ${e.round}` : ''}</div><strong>${esc(e.reviewer)}</strong> reviews ${esc(e.author)}’s changes before anything is applied.`));
        sys.flashBody(sys.mothership, 0xb48cff);
      } else {
        const ok = e.approved === true;
        addFeed(
          feedEl(
            ok ? 'review ok' : 'review bad',
            `<div class="who">${ok ? '✓ REVIEW APPROVED' : e.approved === false ? '✕ CHANGES REQUESTED' : 'REVIEW'}</div><div class="txt">${md((e.findings ?? '').slice(0, 2500) || (ok ? 'No problems found.' : ''))}</div>`,
          ),
        );
        if (!ok) sfx.alert();
      }
      return;
    }
    case 'routed':
      addFeed(feedEl('handoff', `<div class="who">⚡ ROUTED · ${esc(e.category.toUpperCase())}</div><strong>${esc(e.member)}</strong> — ${esc(e.reason)}`));
      return;
    case 'spend':
      totals.cost = e.amount;
      spendKnown = true;
      spendCurrency = e.currency;
      spendBalance = e.balance;
      updateTelemetry();
      return;
  }
}

api.onEvent((e) => {
  if (mode === 'replay' && (e.kind === 'operator' || e.kind === 'permission_request' || (e.kind === 'status' && e.state === 'running'))) replay.close();
  if (mode === 'replay' && e.kind === 'mission' && e.projectId === settings?.activeProjectId) mission = e.mission;
  if (mode === 'live') handle(e);
});

// ------------------------------------------------------------------ commands

const promptEl = $<HTMLTextAreaElement>('prompt');
function autosize(): void {
  promptEl.style.height = 'auto';
  promptEl.style.height = Math.min(promptEl.scrollHeight, 160) + 'px';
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
    addFeed(feedEl('err', 'No crew member is set up yet. Open CONFIG, connect a provider and add a model to your crew.'));
    showSettings(false);
    return;
  }
  if (mode === 'demo') resetMap();
  mode = 'live';
  promptEl.value = '';
  autosize();
  // the task appears in the feed when KEY echoes it back (so the phone sees it too)
  if (api.platform === 'browser') addFeed(feedEl('user', `<div class="who">OPERATOR</div>${esc(text)}`));
  sfx.engage();
  setStatus('running');
  void api.runTask(text);
}

function startDemo(): void {
  if (running) return;
  resetMap();
  mode = 'demo';
  if (uni.view !== 'system') uni.show('system');
  sys.setProject('AURORA', '/Users/you/projects/aurora');
  const text = 'Add a dark mode toggle to the settings page and make sure the tests pass.';
  addFeed(feedEl('user', `<div class="who">OPERATOR · DEMO</div>${esc(text)}`));
  sfx.engage();
  // Afterwards, put the real crew back in the CREW panel.
  void demo.run(text).then(() => {
    if (api.platform !== 'browser') void api.refreshUsage();
  });
}

function stop(): void {
  if (!running) return;
  prompter.cancelAll();
  if (mode === 'demo') demo.stop();
  else void api.stop();
  addFeed(feedEl('err', 'Abort signal sent.'));
}

function resetMap(): void {
  sys.reset();
  tools.clear();
  agentNames.clear();
  agentNames.set(ROOT_AGENT, 'KEY');
  if (crewMembers.length) renderCrew();
  for (const k of Object.keys(opCounts)) delete opCounts[k];
  totals = { cost: 0, inTok: 0, outTok: 0, tools: 0 };
  spendKnown = false;
  renderTodos([]);
  renderInspector(null);
  updateTelemetry();
  $('t-elapsed').textContent = '00:00';
}

$('btn-send').addEventListener('click', submit);
$('btn-stop').addEventListener('click', stop);
$('chip-demo').addEventListener('click', startDemo);
$('chip-new').addEventListener('click', async () => {
  if (running) return;
  await api.newSession();
  resetMap();
  feed.innerHTML = '';
  if (mode === 'demo') mode = 'live';
  setStatus('idle');
  addFeed(feedEl('think', 'NEW SESSION · MEMORY CLEARED'));
});
$('chip-folder').addEventListener('click', async () => {
  if (running) return;
  const p = await api.chooseFolder();
  if (!p) return;
  settings = await api.saveSettings({ cwd: p });
  applySettings();
  resetMap();
  addFeed(feedEl('think', 'WORKING FOLDER · ' + esc(p)));
});
$('btn-clear').addEventListener('click', () => (feed.innerHTML = ''));
$('btn-view').addEventListener('click', () => uni.resetView());
$('btn-labels').addEventListener('click', () => {
  sys.showAllLabels = !sys.showAllLabels;
  $('btn-labels').classList.toggle('on', sys.showAllLabels);
});
$('btn-sound').addEventListener('click', () => {
  sfx.enabled = !sfx.enabled;
  $('btn-sound').classList.toggle('on', sfx.enabled);
  try {
    localStorage.setItem('key.sfx', sfx.enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
});
$('btn-voice').addEventListener('click', async () => {
  if (!settings) return;
  settings = await api.saveSettings({ voice: !settings.voice });
  applySettings();
  if (settings.voice) speak('Voice systems online.');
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
  const typing = document.activeElement === promptEl;
  if (replay.active && !typing && e.key === ' ') {
    e.preventDefault();
    replay.toggle();
  } else if (e.key === 'Escape') {
    if (replay.active) replay.close();
    else stop();
  }
  else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    showSettings(false);
  } else if (!typing && e.key.toLowerCase() === 'l') $('btn-labels').click();
  else if (!typing && e.key.toLowerCase() === 'r') uni.resetView();
  else if (!typing && e.key === '/') {
    e.preventDefault();
    promptEl.focus();
  }
});

function applySettings(): void {
  if (!settings) return;
  $('meta-engine').textContent = providerInfo().short;
  $('meta-model').textContent = modelLabel(activeModel(settings)) || (engineFor(settings.provider) === 'codex' ? 'Codex default' : '—');
  $('meta-mode').textContent = settings.permissionMode;
  setCwdText(settings.cwd);
  $('btn-voice').classList.toggle('on', settings.voice);
  syncGalaxy();
  renderBridgeHeader();
  if (document.body.dataset.view === 'bridge') renderSystems();
  // Without the desktop app there are no crew events: seat the crew from settings.
  if (api.platform === 'browser' && mode === 'live') {
    crewMode = settings.crewMode;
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
  cwd = settings.cwd;
}

function showSettings(welcome: boolean): void {
  if (!settings) return;
  openSettings(api, settings, {
    welcome,
    onSaved: (s) => {
      const folderChanged = s.cwd !== settings?.cwd;
      settings = s;
      applySettings();
      if (folderChanged) resetMap();
    },
    onDemo: welcome || needsKey() ? startDemo : undefined,
  });
}

// ------------------------------------------------------------------ boot

async function boot(): Promise<void> {
  try {
    sfx.enabled = localStorage.getItem('key.sfx') !== '0';
  } catch {
    /* ignore */
  }
  $('btn-sound').classList.toggle('on', sfx.enabled);
  settings = await api.getSettings();
  applySettings();
  void loadMission();
  setStatus('idle');
  updateTelemetry();

  const lines = $('boot-lines');
  const steps = ['Holographic renderer', 'Agent engine link', 'Permission interlocks', 'Telemetry bus'];
  const fast = params.has('demo') || params.has('noboot');
  for (const s of steps) {
    const d = document.createElement('div');
    d.innerHTML = `${s}<span class="ok">ONLINE</span>`;
    lines.appendChild(d);
    await new Promise((r) => setTimeout(r, fast ? 30 : 260));
  }
  await new Promise((r) => setTimeout(r, fast ? 50 : 350));
  $('boot').classList.add('gone');
  setTimeout(() => $('boot').remove(), 800);

  addFeed(feedEl('think', 'SYSTEMS ONLINE · AWAITING ORDERS'));
  const hasSystems = (settings?.projects.length ?? 0) > 0;
  if (params.has('galaxy')) uni.show('galaxy');
  else if (params.has('bridge')) {
    uni.show('system');
    void uni.board();
  } else uni.show(hasSystems || params.has('demo') ? 'system' : 'galaxy');
  if (params.has('demo')) startDemo();
  else if (!hasSystems) {
    addFeed(feedEl('think', 'THE GALAXY IS EMPTY · ADD A STAR SYSTEM TO BEGIN'));
    void offerPort();
  }
  else if (needsKey()) showSettings(true);
  else promptEl.focus();
}

void boot();
