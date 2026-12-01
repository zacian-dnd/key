import { MODELS, type KeyApi, type PermissionDecision, type PublicSettings } from '../../shared/events';
import { esc, inputSummary } from './format';

const root = () => document.getElementById('modal-root')!;

function open(html: string, cls = ''): { el: HTMLDivElement; close: () => void } {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal ${cls}">${html}</div>`;
  root().appendChild(back);
  return { el: back.querySelector('.modal') as HTMLDivElement, close: () => back.remove() };
}

export function modalOpen(): boolean {
  return root().childElementCount > 0;
}

// ---------------------------------------------------------------- permission

function diffPreview(input: Record<string, unknown>): string {
  const lines: string[] = [];
  const add = (oldS: string, newS: string) => {
    for (const l of oldS.split('\n').slice(0, 12)) lines.push(`<span class="del">- ${esc(l)}</span>`);
    for (const l of newS.split('\n').slice(0, 12)) lines.push(`<span class="add">+ ${esc(l)}</span>`);
  };
  if (typeof input.old_string === 'string' && typeof input.new_string === 'string') add(input.old_string, input.new_string);
  else if (Array.isArray(input.edits))
    for (const e of input.edits.slice(0, 4) as { old_string?: string; new_string?: string }[]) add(e.old_string ?? '', e.new_string ?? '');
  else if (typeof input.content === 'string')
    for (const l of input.content.split('\n').slice(0, 24)) lines.push(`<span class="add">+ ${esc(l)}</span>`);
  return lines.join('\n');
}

interface PermReq {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  title?: string;
  description?: string;
  canRemember: boolean;
}

/** Queue of authorization prompts, shown one at a time. */
export class PermissionPrompter {
  private queue: PermReq[] = [];
  private current: { req: PermReq; close: () => void } | null = null;

  constructor(private respond: (id: string, d: PermissionDecision) => void, private onShow: () => void) {}

  push(req: PermReq): void {
    this.queue.push(req);
    if (!this.current) this.next();
  }

  cancel(requestId: string): void {
    this.queue = this.queue.filter((q) => q.requestId !== requestId);
    if (this.current?.req.requestId === requestId) {
      this.current.close();
      this.current = null;
      this.next();
    }
  }

  cancelAll(): void {
    this.queue = [];
    this.current?.close();
    this.current = null;
  }

  private next(): void {
    const req = this.queue.shift();
    if (!req) return;
    this.onShow();
    const summary = inputSummary(req.toolName, req.input);
    const diff = diffPreview(req.input);
    const desc = typeof req.input.description === 'string' ? req.input.description : req.description;
    const { el, close } = open(
      `<h3>AUTHORIZATION REQUIRED</h3>
       <p class="lead">${esc(req.title ?? 'KEY wants to use a tool that needs your approval.')}</p>
       <div class="tool-name">${esc(req.toolName)}</div>
       ${desc ? `<p class="lead">${esc(desc)}</p>` : ''}
       ${summary ? `<pre>${esc(summary)}</pre>` : ''}
       ${diff ? `<pre>${diff}</pre>` : ''}
       <div class="actions">
         <button class="btn danger" data-d="deny">DENY<span class="kbd">ESC</span></button>
         ${req.canRemember ? '<button class="btn" data-d="allow_always">ALLOW FOR SESSION</button>' : ''}
         <button class="btn primary" data-d="allow">ALLOW<span class="kbd">↵</span></button>
       </div>`,
      'warn',
    );
    const decide = (d: PermissionDecision) => {
      document.removeEventListener('keydown', onKey, true);
      close();
      this.current = null;
      this.respond(req.requestId, d);
      this.next();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        decide('deny');
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        decide('allow');
      }
    };
    document.addEventListener('keydown', onKey, true);
    el.querySelectorAll<HTMLButtonElement>('[data-d]').forEach((b) => b.addEventListener('click', () => decide(b.dataset.d as PermissionDecision)));
    (el.querySelector('.btn.primary') as HTMLButtonElement).focus();
    this.current = { req, close };
  }
}

// ---------------------------------------------------------------- settings

const MODE_INFO: Record<string, string> = {
  default: 'Ask me before edits and commands (safest).',
  acceptEdits: 'Edit files freely; ask before commands.',
  plan: 'Read-only: research and propose a plan, change nothing.',
  bypassPermissions: 'Full autonomy: never ask. Only use in folders you can afford to lose.',
};

export function openSettings(api: KeyApi, s: PublicSettings, opts: { welcome?: boolean; onSaved: (s: PublicSettings) => void; onDemo?: () => void }): void {
  const keyHint = s.hasApiKey
    ? 'A key is saved (encrypted on this computer). Leave blank to keep it.'
    : s.envApiKey
      ? 'Using ANTHROPIC_API_KEY from your environment. Paste a key here to override it.'
      : 'Create one at console.anthropic.com → API Keys. It is stored encrypted on this computer only.';
  const { el, close } = open(`
    <h3>${opts.welcome ? 'WELCOME, OPERATOR' : 'SYSTEM CONFIGURATION'}</h3>
    <p class="lead">${
      opts.welcome
        ? 'KEY runs the same agent engine as Claude Code, with a holographic view of everything it does. Add an Anthropic API key to begin, or watch the demo first.'
        : 'Changes apply to the next task you run.'
    }</p>
    <div class="field">
      <label for="f-key">ANTHROPIC API KEY</label>
      <input id="f-key" type="password" placeholder="${s.hasApiKey ? '•••••••••••••••• (saved)' : 'sk-ant-…'}" autocomplete="off" spellcheck="false" />
      <span class="hint">${esc(keyHint)}</span>
    </div>
    <div class="field">
      <label for="f-cwd">WORKING FOLDER</label>
      <div class="row"><input id="f-cwd" type="text" value="${esc(s.cwd)}" spellcheck="false" /><button class="btn" id="f-browse">BROWSE</button></div>
      <span class="hint">KEY can read, edit and run commands inside this folder.</span>
    </div>
    <div class="field">
      <label for="f-model">MODEL</label>
      <select id="f-model">${MODELS.map((m) => `<option value="${m.id}" ${m.id === s.model ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
    </div>
    <div class="field">
      <label for="f-mode">AUTONOMY</label>
      <select id="f-mode">${Object.keys(MODE_INFO)
        .map(
          (k) =>
            `<option value="${k}" ${k === s.permissionMode ? 'selected' : ''}>${
              { default: 'Ask before acting', acceptEdits: 'Auto-accept edits', plan: 'Plan only', bypassPermissions: 'Full autonomy' }[k]
            }</option>`,
        )
        .join('')}</select>
      <span class="hint" id="f-mode-hint">${esc(MODE_INFO[s.permissionMode])}</span>
    </div>
    <div class="field">
      <label class="check"><input type="checkbox" id="f-voice" ${s.voice ? 'checked' : ''}/> Speak mission reports aloud</label>
    </div>
    <div class="actions">
      ${opts.onDemo ? '<button class="btn" id="f-demo">▶ WATCH DEMO</button>' : ''}
      ${opts.welcome ? '' : '<button class="btn" id="f-cancel">CANCEL</button>'}
      <button class="btn primary" id="f-save">SAVE</button>
    </div>`);

  const $ = <T extends HTMLElement>(id: string) => el.querySelector('#' + id) as T;
  const mode = $<HTMLSelectElement>('f-mode');
  mode.addEventListener('change', () => {
    $('f-mode-hint').textContent = MODE_INFO[mode.value];
    $('f-mode-hint').className = mode.value === 'bypassPermissions' ? 'hint warn-text' : 'hint';
  });
  $('f-browse').addEventListener('click', async () => {
    const p = await api.chooseFolder();
    if (p) $<HTMLInputElement>('f-cwd').value = p;
  });
  $('f-cancel')?.addEventListener('click', close);
  $('f-demo')?.addEventListener('click', () => {
    close();
    opts.onDemo?.();
  });
  $('f-save').addEventListener('click', async () => {
    const key = $<HTMLInputElement>('f-key').value.trim();
    const cwd = $<HTMLInputElement>('f-cwd').value.trim();
    const next = await api.saveSettings({
      ...(key ? { apiKey: key } : {}),
      ...(cwd && cwd !== s.cwd ? { cwd } : {}),
      model: $<HTMLSelectElement>('f-model').value,
      permissionMode: mode.value as PublicSettings['permissionMode'],
      voice: $<HTMLInputElement>('f-voice').checked,
    });
    close();
    opts.onSaved(next);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !opts.welcome) close();
  });
  ($('f-key') as HTMLInputElement).focus();
}
