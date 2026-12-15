// KEY phone remote: talks to the desktop app over the Phone Link (HTTP + server-sent events).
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
  setStatus('error', 'Not Paired');
}

// ---------------------------------------------------------------- state

let running = false;
let crew: CrewStatus[] = [];
const agentNames = new Map<string, string>([[ROOT_AGENT, 'KEY']]);
const tools = new Map<string, { el: HTMLDivElement; agentId: string; op: ToolOp }>();
const OP_ICON: Record<ToolOp, string> = { read: '◇', write: '◆', search: '⌕', exec: '▮', fetch: '◎', plan: '☰', spawn: '✦', other: '•' };
const PROVIDER_COLOR: Record<string, string> = { anthropic: '#ff9f0a', 'claude-plan': '#ff9f0a', openai: '#30d158', chatgpt: '#30d158', deepseek: '#0a84ff', local: '#bf5af2' };

function setStatus(state: string, text?: string): void {
  const el = $('r-status');
  el.className = 'r-status ' + state;
  $('r-status-text').textContent = text ?? { idle: 'Ready', running: 'Working', waiting: 'Needs Approval', error: 'Error', done: 'Done' }[state] ?? state;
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
  return agentNames.get(id) ?? 'Subagent';
}

// ---------------------------------------------------------------- crew

function renderCrew(): void {
  const active = crew.filter((c) => c.member.enabled);
  $('r-crew').innerHTML = active.length
    ? active
        .map((c) => {
          const pct = c.usage.leftPct;
          return `<div class="r-cm ${c.state}" style="--pc:${PROVIDER_COLOR[c.member.provider] ?? '#0a84ff'}">
            <div class="r-cm-name">${c.role === 'advisor' ? '★ ' : ''}${esc(c.name.split(' · ')[0])}</div>
            ${pct !== undefined ? `<div class="r-cm-bar"><i style="width:${Math.max(3, pct)}%"></i></div>` : ''}
            <div class="r-cm-use">${esc(c.ready ? usageText(c.member.provider, c.usage) : 'Not set up')}</div>
          </div>`;
        })
        .join('')
    : '<div class="r-empty">No crew yet. Set one up on the computer.</div>';
  const lead = active.find((c) => c.role === 'advisor') ?? active[0];
  if (lead) agentNames.set(ROOT_AGENT, lead.name.split(' · ')[0]);
  renderActivity();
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
  card.innerHTML = `<div class="r-approve-head">Approval Needed</div>
    <div class="r-approve-tool">${esc(e.toolName)}</div>
    ${e.title || e.description ? `<div class="r-approve-desc">${esc(e.title ?? e.description ?? '')}</div>` : ''}
    ${what ? `<pre>${esc(what)}</pre>` : ''}${diff}
    <div class="r-approve-btns">
      <button data-d="deny" class="deny">Deny</button>
      ${e.canRemember ? '<button data-d="allow_always">Always Allow</button>' : ''}
      <button data-d="allow" class="allow">Allow</button>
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

// ---------------------------------------------------------------- activity (what each model is doing now)

interface Act {
  name: string;
  color: string;
  active: Map<string, string>;
  last: string;
  done: boolean;
}
const acts = new Map<string, Act>();
const toolAgent = new Map<string, string>();

function act(id: string): Act {
  let a = acts.get(id);
  if (!a) {
    const nm = label(id);
    const member = crew.find((c) => nm.startsWith(c.name.split(' · ')[0]));
    a = { name: nm, color: member ? PROVIDER_COLOR[member.member.provider] ?? '#0a84ff' : '#8e8e93', active: new Map(), last: '', done: false };
    acts.set(id, a);
  }
  return a;
}

function renderActivity(): void {
  act(ROOT_AGENT).name = label(ROOT_AGENT);
  const rows = [...acts.entries()].filter(([id, a]) => id === ROOT_AGENT || !a.done || a.active.size);
  $('r-activity').innerHTML = rows
    .map(([, a]) => {
      const cur = [...a.active.values()].pop();
      return `<li class="${cur ? 'busy' : ''}"><span class="dot" style="--pc:${a.color}"></span><span class="nm">${esc(a.name)}</span><span class="what">${esc(cur ?? (a.last ? 'Finished ' + a.last : 'Idle'))}</span></li>`;
    })
    .join('');
}

// ---------------------------------------------------------------- mission branch (apply from the phone)

function renderMission(m: MissionInfo | null): void {
  const el = $('r-mission');
  const waiting = !!m && (m.status === 'pending' || m.status === 'rejected' || m.status === 'conflict');
  el.hidden = !waiting;
  if (!m || !waiting) return;
  const what = m.status === 'pending' ? 'Ready to Apply' : m.status === 'rejected' ? 'Review Asked for Changes' : 'Conflict';
  el.innerHTML = `<div class="r-approve r-mission-card">
    <div class="r-approve-head">⎇ ${what}</div>
    <div class="r-approve-tool">${esc(m.title)}</div>
    ${m.message ? `<div class="r-approve-desc">${esc(m.message)}</div>` : ''}
    ${m.review && !m.review.approved && m.review.findings ? `<pre>${esc(m.review.findings.slice(0, 800))}</pre>` : ''}
    <div class="r-approve-btns">
      <button type="button" data-m="discard" class="deny">Discard</button>
      <button type="button" data-m="apply" class="allow">${m.status === 'rejected' ? 'Apply Anyway' : 'Apply'}</button>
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
      add('user', `<div class="who">You${e.source === 'phone' ? ' · Phone' : ' · Computer'}</div>${esc(e.text)}`);
      return;
    case 'status':
      setStatus(e.state);
      if (e.state === 'running' || e.state === 'waiting') setRunning(true);
      else setRunning(false);
      return;
    case 'session':
      return;
    case 'text':
      add('say' + (e.agentId !== ROOT_AGENT ? ' sub' : ''), `<div class="who">${esc(label(e.agentId))}</div>${md(e.text)}`);
      return;
    case 'tool_start': {
      const summary = inputSummary(e.name, e.input) || e.target.label;
      const nm = e.name.replace(/^mcp__/, '');
      const el = add(
        'tool' + (e.agentId !== ROOT_AGENT ? ' sub' : ''),
        `<span class="ico">${OP_ICON[e.op]}</span><span class="name">${esc(nm)}</span><span class="tgt">${esc(summary)}</span><span class="st run"></span>`,
      );
      tools.set(e.id, { el, agentId: e.agentId, op: e.op });
      const a = act(e.agentId);
      a.active.set(e.id, `${nm} ${summary}`.slice(0, 90));
      a.done = false;
      toolAgent.set(e.id, e.agentId);
      renderActivity();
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
          const s = acts.get(e.id);
          if (s) {
            s.done = true;
            s.active.clear();
          }
        }
      }
      const a = toolAgent.get(e.id);
      if (a) {
        const s = acts.get(a);
        if (s) s.last = s.active.get(e.id)?.split(' ')[0] ?? s.last;
        s?.active.delete(e.id);
        toolAgent.delete(e.id);
      }
      renderActivity();
      return;
    }
    case 'agent_spawn': {
      const name = (e.subagentType === 'CREW' ? e.description.split(' · ')[0] : e.description).slice(0, 28);
      agentNames.set(e.id, name);
      acts.delete(e.id);
      act(e.id);
      renderActivity();
      return;
    }
    case 'todos': {
      const done = e.todos.filter((x) => x.status === 'completed').length;
      const cur = e.todos.find((x) => x.status === 'in_progress');
      add('think', `Plan ${done}/${e.todos.length}${cur ? ' · ' + esc(cur.activeForm ?? cur.content) : ''}`);
      return;
    }
    case 'result':
      add('report' + (e.success ? '' : ' fail'), `<div class="who">${e.success ? 'Mission Report' : 'Mission Failed'}</div><div class="stats">${fmtDuration(e.durationMs)} · ${e.turns} turns · ${fmtTokens(e.inputTokens + e.outputTokens)} tokens</div>`);
      if (e.success) navigator.vibrate?.(120);
      return;
    case 'error':
      add('err', esc(e.message));
      return;
    case 'handoff':
      add('handoff', `<div class="who">Handoff</div>${esc(e.from)} is ${esc(e.reason)} → <strong>${esc(e.to)}</strong>`);
      return;
    case 'notice':
      add('think', esc(e.message.slice(0, 120)));
      return;
    case 'crew':
      crew = e.members;
      renderCrew();
      return;
    case 'mission':
      renderMission(e.mission);
      return;
    case 'review':
      if (e.stage === 'start') add('handoff', `<div class="who">Cross Review${e.round > 1 ? ` · Round ${e.round}` : ''}</div><strong>${esc(e.reviewer)}</strong> reviews ${esc(e.author)}’s changes`);
      else add(e.approved ? 'report' : 'handoff', `<div class="who">${e.approved ? '✓ Review Approved' : '✕ Changes Requested'}</div>${md((e.findings ?? '').slice(0, 1200))}`);
      return;
    case 'routed':
      add('handoff', `<div class="who">Routed · ${esc(e.category)}</div><strong>${esc(e.member)}</strong> — ${esc(e.reason)}`);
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
    ? s.projects.map((p) => `<option value="${esc(p.id)}" ${p.id === s.activeProjectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')
    : '<option>No Projects</option>';
    setRunning(s.running);
}

// ---------------------------------------------------------------- connection

let es: EventSource | null = null;
function connect(): void {
  if (!token) return showUnpaired();
  es?.close();
  es = new EventSource(`/api/events?k=${encodeURIComponent(token)}`);
  $('r-conn').textContent = 'Connecting…';
  es.addEventListener('open', () => {
    $('r-conn').textContent = 'Connected';
    // The header shows the mission, not the link: stop it repeating "Connecting" once the footer says Connected.
    if ($('r-status-text').textContent === 'Connecting') setStatus(running ? 'running' : 'idle');
  });
  es.addEventListener('snapshot', (m) => {
    const snap = JSON.parse((m as MessageEvent).data) as { events: HudEvent[]; crew: HudEvent | null; mission?: HudEvent | null; pending: HudEvent[]; state: RemoteState };
    feed.innerHTML = '';
    approvals.innerHTML = '';
    tools.clear();
    acts.clear();
    toolAgent.clear();
    if (snap.crew) handle(snap.crew);
    renderMission(snap.mission?.kind === 'mission' ? snap.mission.mission : null);
    for (const e of snap.events) handle(e);
    for (const e of snap.pending) handle(e);
    applyState(snap.state);
    renderActivity();
    if (!snap.state.running) setStatus('idle');
    $('r-unpaired').hidden = true;
    $('r-main').hidden = false;
  });
  es.addEventListener('hud', (m) => handle(JSON.parse((m as MessageEvent).data)));
  es.addEventListener('state', (m) => applyState(JSON.parse((m as MessageEvent).data)));
  es.addEventListener('error', async () => {
    $('r-conn').textContent = 'Reconnecting…';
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
    acts.clear();
    renderActivity();
  }
});

renderActivity();
connect();
