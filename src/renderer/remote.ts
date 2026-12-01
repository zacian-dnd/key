// KEY phone remote: talks to the desktop app over the Phone Link (HTTP + server-sent events).
import '@fontsource/orbitron/500.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/600.css';
import '@fontsource/jetbrains-mono/400.css';
import './remote.css';
import { ROOT_AGENT, type HudEvent, type PermissionDecision, type ToolOp } from '../shared/events';
import { usageText, type CrewStatus } from '../shared/crew';
import type { MissionInfo } from '../shared/missions';
import { esc, fmtDuration, fmtTokens, inputSummary, md } from './hud/format';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- pairing key

const KEY_STORE = 'key.remote.k';
let token = '';
{
  const m = location.hash.match(/k=([\w-]+)/);
  if (m) {
    token = m[1];
    try {
      localStorage.setItem(KEY_STORE, token);
    } catch {
      /* private mode: keep it in memory */
    }
    history.replaceState(null, '', location.pathname); // don't leave the key in the address bar
  } else {
    try {
      token = localStorage.getItem(KEY_STORE) ?? '';
    } catch {
      token = '';
    }
  }
}

async function post(path: string, body: unknown = {}): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) showUnpaired();
    return r.ok ? { ok: true } : { ok: false, error: j.error ?? `HTTP ${r.status}` };
  } catch {
    return { ok: false, error: 'KEY is unreachable' };
  }
}

function showUnpaired(): void {
  $('r-unpaired').hidden = false;
  $('r-main').hidden = true;
  setStatus('error', 'NOT PAIRED');
}

// ---------------------------------------------------------------- state

let running = false;
let crew: CrewStatus[] = [];
const agentNames = new Map<string, string>([[ROOT_AGENT, 'KEY']]);
const tools = new Map<string, { el: HTMLDivElement; agentId: string; op: ToolOp }>();
const OP_ICON: Record<ToolOp, string> = { read: '◇', write: '◆', search: '⌕', exec: '▮', fetch: '◎', plan: '☰', spawn: '✦', other: '•' };
const OP_COLOR: Record<ToolOp, string> = { read: '#5fe9ff', search: '#8fb8ff', write: '#ffa53d', exec: '#ffd166', fetch: '#6dffb3', plan: '#b48cff', spawn: '#b48cff', other: '#c9f6ff' };
const PROVIDER_COLOR: Record<string, string> = { anthropic: '#ffb27a', 'claude-plan': '#ffc68f', openai: '#6dffb3', chatgpt: '#7dffc8', deepseek: '#7aa2ff', local: '#d59cff' };

function setStatus(state: string, text?: string): void {
  const el = $('r-status');
  el.className = 'r-status ' + state;
  $('r-status-text').textContent = text ?? { idle: 'STANDBY', running: 'ENGAGED', waiting: 'AWAITING AUTH', error: 'FAULT', done: 'COMPLETE' }[state] ?? state.toUpperCase();
}

function setRunning(r: boolean): void {
  running = r;
  $('r-send').hidden = r;
  $('r-stop').hidden = !r;
  $<HTMLSelectElement>('r-system').disabled = r;
}

// ---------------------------------------------------------------- feed

const feed = $('r-feed');
function add(cls: string, html: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'ev ' + cls;
  d.innerHTML = html;
  const atTop = feed.scrollTop < 60;
  feed.prepend(d); // newest first on a phone
  while (feed.childElementCount > 250) feed.lastElementChild?.remove();
  if (atTop) feed.scrollTop = 0;
  return d;
}

function label(id: string): string {
  return agentNames.get(id) ?? 'SUBAGENT';
}

// ---------------------------------------------------------------- crew

function renderCrew(): void {
  const active = crew.filter((c) => c.member.enabled);
  $('r-crew').innerHTML = active.length
    ? active
        .map((c) => {
          const pct = c.usage.leftPct;
          return `<div class="r-cm ${c.state}" style="--pc:${PROVIDER_COLOR[c.member.provider] ?? '#5fe9ff'}">
            <div class="r-cm-name">${c.role === 'advisor' ? '★ ' : ''}${esc(c.name.split(' · ')[0])}</div>
            ${pct !== undefined ? `<div class="r-cm-bar"><i style="width:${Math.max(3, pct)}%"></i></div>` : ''}
            <div class="r-cm-use">${esc(c.ready ? usageText(c.member.provider, c.usage) : 'not set up')}</div>
          </div>`;
        })
        .join('')
    : '<div class="r-empty">No crew yet — set one up on the computer.</div>';
  const lead = active.find((c) => c.role === 'advisor') ?? active[0];
  if (lead) agentNames.set(ROOT_AGENT, lead.name.split(' · ')[0].toUpperCase());
}

// ---------------------------------------------------------------- approvals

const approvals = $('r-approvals');
function addApproval(e: Extract<HudEvent, { kind: 'permission_request' }>): void {
  if (approvals.querySelector(`[data-id="${CSS.escape(e.requestId)}"]`)) return;
  const what = inputSummary(e.toolName, e.input);
  const diff =
    typeof e.input.old_string === 'string' || typeof e.input.content === 'string'
      ? `<pre>${esc(String(e.input.new_string ?? e.input.content ?? '').slice(0, 600))}</pre>`
      : '';
  const card = document.createElement('div');
  card.className = 'r-approve';
  card.dataset.id = e.requestId;
  card.innerHTML = `<div class="r-approve-head">AUTHORIZATION REQUIRED</div>
    <div class="r-approve-tool">${esc(e.toolName)}</div>
    ${e.title || e.description ? `<div class="r-approve-desc">${esc(e.title ?? e.description ?? '')}</div>` : ''}
    ${what ? `<pre>${esc(what)}</pre>` : ''}${diff}
    <div class="r-approve-btns">
      <button data-d="deny" class="deny">DENY</button>
      ${e.canRemember ? '<button data-d="allow_always">ALLOW FOR SESSION</button>' : ''}
      <button data-d="allow" class="allow">ALLOW</button>
    </div>`;
  card.querySelectorAll<HTMLButtonElement>('[data-d]').forEach((b) =>
    b.addEventListener('click', async () => {
      card.classList.add('sent');
      const r = await post('/api/permission', { requestId: e.requestId, decision: b.dataset.d as PermissionDecision });
      if (!r.ok) card.classList.remove('sent');
    }),
  );
  approvals.prepend(card);
  navigator.vibrate?.([80, 60, 80]);
}

function removeApproval(id: string): void {
  approvals.querySelector(`[data-id="${CSS.escape(id)}"]`)?.remove();
}

// ---------------------------------------------------------------- radar (top-down solar system)

const PLANETS: { id: string; label: string; r: number; color: string; a: number }[] = [
  { id: 'read', label: 'READ', r: 0.3, color: '#5fe9ff', a: 0.4 },
  { id: 'search', label: 'SCAN', r: 0.4, color: '#8fb8ff', a: 2.8 },
  { id: 'write', label: 'FORGE', r: 0.5, color: '#ffa53d', a: 5.2 },
  { id: 'exec', label: 'SHELL', r: 0.6, color: '#ffd166', a: 1.4 },
  { id: 'fetch', label: 'NET', r: 0.72, color: '#6dffb3', a: 3.9 },
  { id: 'mcp', label: 'MCP', r: 0.84, color: '#d59cff', a: 0.9 },
  { id: 'other', label: 'TOOLS', r: 0.95, color: '#a9c7d6', a: 4.6 },
];
const flash = new Map<string, number>();
interface Ship {
  x: number;
  y: number;
  target: string | null;
  active: Set<string>;
  idle: number;
  color: string;
  name: string;
  trail: [number, number][];
  done: boolean;
}
const ships = new Map<string, Ship>();
const toolAgent = new Map<string, string>();

function planetFor(op: ToolOp, targetKind: string): string | null {
  if (targetKind === 'mcp') return 'mcp';
  return ['read', 'search', 'write', 'exec', 'fetch', 'other'].includes(op) ? op : null;
}

const canvas = $<HTMLCanvasElement>('r-radar');
const ctx = canvas.getContext('2d')!;
let t0 = performance.now();

function geometry() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const R = Math.min(w, h * 1.6) / 2 - 14;
  return { w, h, cx: w / 2, cy: h / 2, R };
}

function planetPos(p: (typeof PLANETS)[number], t: number) {
  const g = geometry();
  const a = p.a + t * (0.05 / p.r);
  return { x: g.cx + Math.cos(a) * p.r * g.R, y: g.cy + Math.sin(a) * p.r * g.R * 0.55 };
}

function motherPos(t: number) {
  const g = geometry();
  const a = t * 0.03 + 0.6;
  return { x: g.cx + Math.cos(a) * 0.2 * g.R, y: g.cy + Math.sin(a) * 0.2 * g.R * 0.55 };
}

function ship(id: string): Ship {
  let s = ships.get(id);
  if (!s) {
    const m = motherPos((performance.now() - t0) / 1000);
    const member = crew.find((c) => label(id).startsWith(c.name.split(' · ')[0].toUpperCase()));
    s = { x: m.x, y: m.y, target: null, active: new Set(), idle: 0, color: id === ROOT_AGENT ? '#5fe9ff' : member ? PROVIDER_COLOR[member.member.provider] ?? '#b48cff' : '#b48cff', name: label(id), trail: [], done: false };
    ships.set(id, s);
  }
  return s;
}

function draw(): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const g = geometry();
  if (canvas.width !== Math.round(g.w * dpr)) {
    canvas.width = Math.round(g.w * dpr);
    canvas.height = Math.round(g.h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, g.w, g.h);
  const t = (performance.now() - t0) / 1000;
  const now = performance.now();

  // orbits
  ctx.lineWidth = 1;
  for (const p of PLANETS) {
    ctx.strokeStyle = p.color + '30';
    ctx.beginPath();
    ctx.ellipse(g.cx, g.cy, p.r * g.R, p.r * g.R * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  // sun
  const sun = ctx.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, 26);
  sun.addColorStop(0, '#fff6dc');
  sun.addColorStop(0.35, '#ffc46b');
  sun.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = sun;
  ctx.beginPath();
  ctx.arc(g.cx, g.cy, 26, 0, Math.PI * 2);
  ctx.fill();
  // planets
  ctx.font = '600 9px Rajdhani, sans-serif';
  ctx.textAlign = 'center';
  for (const p of PLANETS) {
    const { x, y } = planetPos(p, t);
    const f = Math.max(0, 1 - (now - (flash.get(p.id) ?? 0)) / 900);
    if (f > 0) {
      ctx.fillStyle = p.color + Math.round(f * 120).toString(16).padStart(2, '0');
      ctx.beginPath();
      ctx.arc(x, y, 6 + f * 14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#9fc7d4';
    ctx.fillText(p.label, x, y - 9);
  }
  // mothership
  const m = motherPos(t);
  ctx.fillStyle = '#d6f6ff';
  ctx.beginPath();
  ctx.moveTo(m.x + 7, m.y);
  ctx.lineTo(m.x - 6, m.y - 4);
  ctx.lineTo(m.x - 4, m.y);
  ctx.lineTo(m.x - 6, m.y + 4);
  ctx.closePath();
  ctx.fill();
  // ships
  for (const [id, s] of ships) {
    if (s.target && !s.active.size && now - s.idle > 1200) s.target = null;
    let gx = m.x;
    let gy = m.y;
    if (s.target) {
      const p = PLANETS.find((x) => x.id === s.target)!;
      const pp = planetPos(p, t);
      gx = pp.x + Math.cos(t * 3) * 9;
      gy = pp.y + Math.sin(t * 3) * 6;
    }
    s.x += (gx - s.x) * 0.08;
    s.y += (gy - s.y) * 0.08;
    s.trail.unshift([s.x, s.y]);
    s.trail.length = Math.min(s.trail.length, 16);
    const home = !s.target && Math.hypot(gx - s.x, gy - s.y) < 2;
    if (home && s.done && id !== ROOT_AGENT) {
      ships.delete(id);
      continue;
    }
    if (home) continue;
    ctx.strokeStyle = s.color + '80';
    ctx.beginPath();
    s.trail.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#d6f6ff';
    ctx.fillText(s.name.slice(0, 14), s.x, s.y + 13);
  }
  requestAnimationFrame(draw);
}

// ---------------------------------------------------------------- mission branch (apply from the phone)

function renderMission(m: MissionInfo | null): void {
  const el = $('r-mission');
  const waiting = !!m && (m.status === 'pending' || m.status === 'rejected' || m.status === 'conflict');
  el.hidden = !waiting;
  if (!m || !waiting) return;
  const what = m.status === 'pending' ? 'READY TO APPLY' : m.status === 'rejected' ? 'REVIEW ASKED FOR CHANGES' : 'CONFLICT';
  el.innerHTML = `<div class="r-approve r-mission-card">
    <div class="r-approve-head">⎇ ${what}</div>
    <div class="r-approve-tool">${esc(m.title)}</div>
    ${m.message ? `<div class="r-approve-desc">${esc(m.message)}</div>` : ''}
    ${m.review && !m.review.approved && m.review.findings ? `<pre>${esc(m.review.findings.slice(0, 800))}</pre>` : ''}
    <div class="r-approve-btns">
      <button type="button" data-m="discard" class="deny">DISCARD</button>
      <button type="button" data-m="apply" class="allow">${m.status === 'rejected' ? 'APPLY ANYWAY' : 'APPLY'}</button>
    </div></div>`;
  el.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.dataset.m === 'discard' && !confirm('Throw this mission away? The project stays as it is.')) return;
      const r = await post(`/api/mission/${b.dataset.m}`);
      if (!r.ok) add('err', esc(r.error ?? 'Failed'));
    }),
  );
}

// ---------------------------------------------------------------- events

function handle(e: HudEvent): void {
  switch (e.kind) {
    case 'operator':
      add('user', `<div class="who">OPERATOR${e.source === 'phone' ? ' · 📱' : ' · 🖥'}</div>${esc(e.text)}`);
      return;
    case 'status':
      setStatus(e.state);
      if (e.state === 'running' || e.state === 'waiting') setRunning(true);
      else setRunning(false);
      return;
    case 'session':
      $('r-radar-label').textContent = e.cwd.split(/[\\/]/).filter(Boolean).pop()?.toUpperCase() ?? '';
      return;
    case 'text':
      add('say' + (e.agentId !== ROOT_AGENT ? ' sub' : ''), `<div class="who">${esc(label(e.agentId))}</div>${md(e.text)}`);
      return;
    case 'tool_start': {
      const el = add(
        'tool' + (e.agentId !== ROOT_AGENT ? ' sub' : ''),
        `<span class="ico" style="color:${OP_COLOR[e.op]}">${OP_ICON[e.op]}</span><span class="name" style="color:${OP_COLOR[e.op]}">${esc(e.name.replace(/^mcp__/, '').toUpperCase())}</span><span class="tgt">${esc(
          inputSummary(e.name, e.input) || e.target.label,
        )}</span><span class="st run"></span>`,
      );
      tools.set(e.id, { el, agentId: e.agentId, op: e.op });
      const p = planetFor(e.op, e.target.kind);
      if (p) {
        const s = ship(e.agentId);
        s.target = p;
        s.active.add(e.id);
        s.done = false;
        toolAgent.set(e.id, e.agentId);
        setTimeout(() => flash.set(p, performance.now()), 600);
      }
      return;
    }
    case 'tool_end': {
      const t = tools.get(e.id);
      if (t) {
        const st = t.el.querySelector('.st')!;
        st.className = 'st ' + (e.isError ? 'err' : 'ok');
        st.textContent = e.isError ? '✕' : '✓';
        tools.delete(e.id);
        if (t.op === 'spawn') {
          const s = ships.get(e.id);
          if (s) {
            s.done = true;
            s.target = null;
          }
        }
      }
      const a = toolAgent.get(e.id);
      if (a) {
        const s = ships.get(a);
        s?.active.delete(e.id);
        if (s) s.idle = performance.now();
        toolAgent.delete(e.id);
      }
      return;
    }
    case 'agent_spawn': {
      const name = (e.subagentType === 'CREW' ? e.description.split(' · ')[0] : e.description).toUpperCase().slice(0, 24);
      agentNames.set(e.id, name);
      ship(e.id);
      return;
    }
    case 'todos': {
      const done = e.todos.filter((x) => x.status === 'completed').length;
      const cur = e.todos.find((x) => x.status === 'in_progress');
      add('think', `PLAN ${done}/${e.todos.length}${cur ? ' · ' + esc(cur.activeForm ?? cur.content) : ''}`);
      return;
    }
    case 'result':
      add('report' + (e.success ? '' : ' fail'), `<div class="who">${e.success ? 'MISSION REPORT' : 'MISSION FAILED'}</div><div class="stats">${fmtDuration(e.durationMs)} · ${e.turns} turns · ${fmtTokens(e.inputTokens + e.outputTokens)} tokens</div>`);
      if (e.success) navigator.vibrate?.(120);
      return;
    case 'error':
      add('err', esc(e.message));
      return;
    case 'handoff':
      add('handoff', `<div class="who">HANDOFF</div>${esc(e.from)} is ${esc(e.reason)} → <strong>${esc(e.to)}</strong>`);
      return;
    case 'notice':
      add('think', esc(e.message.toUpperCase().slice(0, 120)));
      return;
    case 'crew':
      crew = e.members;
      renderCrew();
      return;
    case 'mission':
      renderMission(e.mission);
      return;
    case 'review':
      if (e.stage === 'start') add('handoff', `<div class="who">CROSS REVIEW${e.round > 1 ? ` · ROUND ${e.round}` : ''}</div><strong>${esc(e.reviewer)}</strong> reviews ${esc(e.author)}’s changes`);
      else add(e.approved ? 'report' : 'handoff', `<div class="who">${e.approved ? '✓ REVIEW APPROVED' : '✕ CHANGES REQUESTED'}</div>${md((e.findings ?? '').slice(0, 1200))}`);
      return;
    case 'routed':
      add('handoff', `<div class="who">⚡ ROUTED · ${esc(e.category.toUpperCase())}</div><strong>${esc(e.member)}</strong> — ${esc(e.reason)}`);
      return;
    case 'permission_request':
      addApproval(e);
      return;
    case 'permission_cancelled':
      removeApproval(e.requestId);
      return;
    default:
      return;
  }
}

interface RemoteState {
  projects: { id: string; name: string; cwd: string }[];
  activeProjectId: string;
  running: boolean;
}

function applyState(s: RemoteState): void {
  const sel = $<HTMLSelectElement>('r-system');
  sel.innerHTML = s.projects.length
    ? s.projects.map((p) => `<option value="${esc(p.id)}" ${p.id === s.activeProjectId ? 'selected' : ''}>✦ ${esc(p.name.toUpperCase())}</option>`).join('')
    : '<option>EMPTY GALAXY</option>';
  const ap = s.projects.find((p) => p.id === s.activeProjectId);
  $('r-radar-label').textContent = ap ? ap.name.toUpperCase() : 'NO STAR SYSTEM';
  setRunning(s.running);
}

// ---------------------------------------------------------------- connection

let es: EventSource | null = null;
function connect(): void {
  if (!token) return showUnpaired();
  es?.close();
  es = new EventSource(`/api/events?k=${encodeURIComponent(token)}`);
  $('r-conn').textContent = 'CONNECTING…';
  es.addEventListener('open', () => ($('r-conn').textContent = '● LINKED'));
  es.addEventListener('snapshot', (m) => {
    const snap = JSON.parse((m as MessageEvent).data) as { events: HudEvent[]; crew: HudEvent | null; mission?: HudEvent | null; pending: HudEvent[]; state: RemoteState };
    feed.innerHTML = '';
    approvals.innerHTML = '';
    tools.clear();
    if (snap.crew) handle(snap.crew);
    renderMission(snap.mission?.kind === 'mission' ? snap.mission.mission : null);
    for (const e of snap.events) handle(e);
    for (const e of snap.pending) handle(e);
    applyState(snap.state);
    if (!snap.state.running) setStatus('idle');
    $('r-unpaired').hidden = true;
    $('r-main').hidden = false;
  });
  es.addEventListener('hud', (m) => handle(JSON.parse((m as MessageEvent).data)));
  es.addEventListener('state', (m) => applyState(JSON.parse((m as MessageEvent).data)));
  es.addEventListener('error', async () => {
    $('r-conn').textContent = '○ RECONNECTING…';
    if (es?.readyState === EventSource.CLOSED) {
      // was it the key? (401) — otherwise keep retrying
      const r = await post('/api/usage');
      if (r.error && /Not paired|Too many/.test(r.error)) return showUnpaired();
      setTimeout(connect, 3000);
    }
  });
}

// ---------------------------------------------------------------- controls

const prompt = $<HTMLTextAreaElement>('r-prompt');
prompt.addEventListener('input', () => {
  prompt.style.height = 'auto';
  prompt.style.height = Math.min(prompt.scrollHeight, 140) + 'px';
});
async function send(): Promise<void> {
  const text = prompt.value.trim();
  if (!text || running) return;
  $<HTMLButtonElement>('r-send').disabled = true;
  const r = await post('/api/task', { prompt: text });
  $<HTMLButtonElement>('r-send').disabled = false;
  if (r.ok) {
    prompt.value = '';
    prompt.style.height = 'auto';
    prompt.blur();
  } else add('err', esc(r.error ?? 'Could not send'));
}
$('r-send').addEventListener('click', () => void send());
prompt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    void send();
  }
});
$('r-stop').addEventListener('click', () => void post('/api/stop'));
$('r-new').addEventListener('click', async () => {
  if (running) return;
  await post('/api/new-session');
  feed.innerHTML = '';
});
$('r-usage').addEventListener('click', () => void post('/api/usage'));
$<HTMLSelectElement>('r-system').addEventListener('change', async (e) => {
  const r = await post('/api/project', { id: (e.target as HTMLSelectElement).value });
  if (!r.ok) add('err', esc(r.error ?? 'Could not switch'));
  else {
    feed.innerHTML = '';
    ships.clear();
  }
});

requestAnimationFrame(draw);
t0 = performance.now();
connect();
