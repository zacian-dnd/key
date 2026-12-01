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
import { usageText, type CrewStatus } from '../shared/crew';
import { getApi } from './api';
import { DemoRunner } from './demo';
import { esc, fmtDuration, fmtTokens, inputSummary, md, plain } from './hud/format';
import { modalOpen, openSettings, PermissionPrompter } from './hud/modals';
import { Sfx } from './hud/sfx';
import { OP_COLORS, type GNode } from './scene/graph';
import { HoloScene } from './scene/scene';

// ------------------------------------------------------------------ setup

const api = getApi();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
document.body.classList.add(api.platform === 'darwin' ? 'mac' : api.platform === 'win32' ? 'win' : 'other');

const holo = new HoloScene($('stage'));
const graph = holo.graph;
const sfx = new Sfx();
const params = new URLSearchParams(location.search);

let settings: PublicSettings | null = null;
let mode: 'live' | 'demo' = 'live';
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
  node: GNode;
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
let crewMode: 'single' | 'advisor' = 'single';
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
  graph.setAgentState(ROOT_AGENT, s === 'idle' ? 'idle' : s);
  const busy = s === 'running' || s === 'waiting';
  if (busy && !running) taskStart = Date.now();
  running = busy;
  $('btn-stop').hidden = !busy;
  $('btn-send').hidden = busy;
}

function updateTelemetry(): void {
  const st = graph.stats();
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
  agent: 'AGENT CORE',
  root: 'PROJECT ROOT',
  dir: 'DIRECTORY',
  file: 'FILE',
  command: 'SHELL COMMAND',
  web: 'NETWORK ENDPOINT',
  mcp: 'MCP SERVER',
  hub: 'SUBSYSTEM',
  other: 'TOOL',
};

function renderInspector(n: GNode | null): void {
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
      return `<li style="--op:${col}"><span class="tl">${st} ${esc(h.tool)}</span> ${esc(h.detail.slice(0, 120))}${sum}</li>`;
    })
    .join('');
  $('inspector-body').innerHTML = `
    <div class="insp-kind">${KIND_NAME[n.kind] ?? n.kind}${n.written ? ' · MODIFIED' : ''}${n.seen ? ' · DISCOVERED' : ''}</div>
    <div class="insp-title">${esc(n.label)}</div>
    <div class="insp-detail">${esc(n.detail)}</div>
    ${counts ? `<div class="insp-counts">${counts}</div>` : ''}
    ${hist ? `<ul class="insp-hist">${hist}</ul>` : '<div class="empty" style="padding:0">No direct activity yet.</div>'}`;
}

holo.onSelect = (n) => renderInspector(n);
$('btn-unlock').addEventListener('click', () => {
  graph.select(null);
  renderInspector(null);
});

function refreshInspectorFor(n: GNode): void {
  if (graph.selected === n) renderInspector(n);
}

// ------------------------------------------------------------------ crew panel

function renderCrew(): void {
  $('crew-mode').textContent = crewMode === 'advisor' ? 'ADVISOR MODE' : 'SINGLE + FAILOVER';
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
      const role = c.role === 'advisor' ? (crewMode === 'advisor' ? 'ADVISOR' : 'LEAD') : '';
      return `<li class="crew-m ${c.state}${c === lead && running ? ' lead' : ''}" title="${esc(c.member.skills)}">
        <span class="dot"></span>
        <div><div class="cm-name">${c.role === 'advisor' ? '<span class="star">★</span> ' : ''}${esc(c.name)}${role ? `<span class="cm-role">${role}</span>` : ''}</div>
        <div class="cm-usage">${bar}${esc(text)}</div></div></li>`;
    })
    .join('');
  // The main core wears the name of whoever leads.
  const name = mode === 'live' ? (lead?.name ?? 'KEY').toUpperCase() : 'KEY';
  agentNames.set(ROOT_AGENT, name);
  if (graph.root.labelEl.textContent !== name) graph.root.labelEl.textContent = name;
  if (lead && mode === 'live') {
    $('meta-engine').textContent = PROVIDERS.find((p) => p.id === lead.member.provider)?.short ?? '';
    $('meta-model').textContent = lead.name.split(' · ')[0];
  }
}

$('btn-usage').addEventListener('click', () => {
  $('crew').insertAdjacentHTML('afterbegin', '<li class="empty">Re-checking usage…</li>');
  void api.refreshUsage();
});

// ------------------------------------------------------------------ voice

function speak(text: string): void {
  if (!settings?.voice || !('speechSynthesis' in window)) return;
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
    graph.addSeenFile(rel);
    added++;
  }
}

function handle(e: HudEvent): void {
  switch (e.kind) {
    case 'session': {
      cwd = e.cwd;
      $('meta-model').textContent = modelLabel(e.model);
      $('meta-mode').textContent = e.permissionMode;
      const rootDir = graph.ensureTarget({ kind: 'dir', key: '.', label: 'project' });
      const name = e.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'project';
      rootDir.label = name.toUpperCase();
      rootDir.detail = e.cwd;
      rootDir.labelEl.textContent = rootDir.label;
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
      graph.nodes.get('agent:' + e.agentId)?.core?.kick(0.8);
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
      graph.nodes.get('agent:' + e.agentId)?.core?.kick(0.5);
      return;
    }
    case 'tool_start': {
      totals.tools++;
      opCounts[e.op] = (opCounts[e.op] ?? 0) + 1;
      const agent = graph.ensureAgent(e.agentId, e.agentId === ROOT_AGENT ? null : ROOT_AGENT, agentLabel(e.agentId));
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

      let node: GNode;
      if (e.op === 'spawn') {
        node = agent; // the new core arrives with agent_spawn
      } else if (e.op === 'plan') {
        node = agent;
        agent.core?.kick(0.6);
      } else {
        node = graph.ensureTarget(e.target);
        graph.record(node, { t: Date.now(), tool: e.name, op: e.op, detail: summary, status: 'running' });
        graph.lock(e.id, node, color);
        graph.pulse(agent, node, color, {
          onArrive: () => {
            graph.flash(node, color);
            graph.shock(node, color, node.kind === 'dir' || node.kind === 'root' ? 4 : 2.2);
            if (e.op === 'write') {
              node.written = true;
              sfx.write();
            }
            updateTelemetry();
          },
        });
        refreshInspectorFor(node);
      }
      sfx.tick();
      el.addEventListener('click', () => {
        el.classList.toggle('open');
        graph.select(node);
        holo.focus(node);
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
      graph.unlock(e.id);
      const st = t.el.querySelector('.st')!;
      st.className = 'st ' + (e.isError ? 'err' : 'ok');
      st.textContent = e.isError ? '✕' : '✓';
      if (e.summary) t.el.querySelector('.details')!.insertAdjacentHTML('beforeend', `<pre>${esc(e.summary.slice(0, 3000))}</pre>`);
      const rec = t.node.history.find((h) => h.status === 'running' && h.tool === t.name);
      if (rec) {
        rec.status = e.isError ? 'error' : 'ok';
        rec.summary = e.summary;
      }
      const agent = graph.nodes.get('agent:' + t.agentId) ?? graph.root;
      if (t.op === 'spawn') {
        const subCore = graph.nodes.get('agent:' + e.id);
        subCore?.core?.setState(e.isError ? 'error' : 'done');
        if (subCore) graph.pulse(subCore, agent, OP_COLORS.spawn, { dur: 0.6, width: 0.7 });
      } else if (e.isError) {
        t.node.error = true;
        graph.flash(t.node, OP_COLORS.error);
        graph.shock(t.node, OP_COLORS.error, 3);
        sfx.error();
      } else if (t.node !== agent) {
        t.node.error = false;
        if (t.op === 'read' || t.op === 'search' || t.op === 'fetch' || t.op === 'exec') {
          graph.pulse(t.node, agent, OP_COLORS.return, { dur: 0.5, width: 0.45 });
        }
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
      const parent = graph.ensureAgent(e.parentId, e.parentId === ROOT_AGENT ? null : ROOT_AGENT, agentLabel(e.parentId));
      const core = graph.ensureAgent(e.id, e.parentId, agentNames.get(e.id)!);
      core.core?.setState('running');
      graph.pulse(parent, core, OP_COLORS.spawn, { width: 1.2, onArrive: () => graph.shock(core, OP_COLORS.spawn, 3.5) });
      const t = tools.get(e.id);
      if (t) t.node = core;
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
      graph.shock(graph.root, 0xffb547, 7);
      graph.root.core?.kick(1.2);
      sfx.alert();
      return;
    }
    case 'notice':
      addFeed(feedEl('think', esc(e.message.toUpperCase().slice(0, 140))));
      return;
    case 'login_url': {
      const line = document.getElementById('f-gpt-status');
      if (line) line.innerHTML = `Finish signing in on OpenAI’s page in your browser… <a href="${esc(e.url)}" target="_blank" rel="noopener">Didn’t open? Click here.</a>`;
      return;
    }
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
  addFeed(feedEl('user', `<div class="who">OPERATOR</div>${esc(text)}`));
  sfx.engage();
  setStatus('running');
  void api.runTask(text);
}

function startDemo(): void {
  if (running) return;
  resetMap();
  mode = 'demo';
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
  graph.reset();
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
$('btn-view').addEventListener('click', () => holo.resetView());
$('btn-labels').addEventListener('click', () => {
  graph.showAllLabels = !graph.showAllLabels;
  $('btn-labels').classList.toggle('on', graph.showAllLabels);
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

promptEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});
document.addEventListener('keydown', (e) => {
  if (modalOpen()) return;
  const typing = document.activeElement === promptEl;
  if (e.key === 'Escape') stop();
  else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    showSettings(false);
  } else if (!typing && e.key.toLowerCase() === 'l') $('btn-labels').click();
  else if (!typing && e.key.toLowerCase() === 'r') holo.resetView();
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
  if (params.has('demo')) startDemo();
  else if (needsKey()) showSettings(true);
  else promptEl.focus();
}

void boot();
