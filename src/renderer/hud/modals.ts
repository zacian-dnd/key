import {
  DEEPSEEK_MODELS,
  LOCAL_PRESETS,
  MODELS,
  PROVIDERS,
  type KeyApi,
  type PermissionDecision,
  type ProviderId,
  type PublicSettings,
} from '../../shared/events';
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

const PROVIDER_BLURB: Record<ProviderId, string> = {
  anthropic: 'Pay-as-you-go with an Anthropic API key.',
  'claude-plan': 'Use your Claude Pro or Max subscription.',
  openai: 'OpenAI models on the Codex engine, pay-as-you-go.',
  chatgpt: 'Use your ChatGPT Plus or Pro plan via Codex.',
  deepseek: 'DeepSeek models through their Anthropic-compatible API.',
  local: 'Run open models on your own computer. Free and private.',
};

export function openSettings(
  api: KeyApi,
  s: PublicSettings,
  opts: { welcome?: boolean; onSaved: (s: PublicSettings) => void; onDemo?: () => void },
): void {
  const anthropicHint = s.hasApiKey
    ? 'A key is saved (encrypted on this computer). Leave blank to keep it.'
    : s.envApiKey
      ? 'Using ANTHROPIC_API_KEY from your environment. Paste a key here to override it.'
      : 'Create one at console.anthropic.com → API Keys. Stored encrypted on this computer only.';
  const claudeModelOptions = MODELS.map((m) => `<option value="${m.id}" ${m.id === s.model ? 'selected' : ''}>${m.label}</option>`).join('');

  const { el, close } = open(`
    <h3>${opts.welcome ? 'WELCOME, OPERATOR' : 'SYSTEM CONFIGURATION'}</h3>
    <p class="lead">${
      opts.welcome
        ? 'KEY runs the same agent engine as Claude Code, with a holographic view of everything it does. Pick the AI that powers it, or watch the demo first.'
        : 'Changes apply to the next task you run.'
    }</p>

    <div class="field">
      <label>AI ENGINE</label>
      <div class="seg" id="f-provider">
        ${PROVIDERS.map(
          (p) => `<button type="button" class="seg-btn ${p.id === s.provider ? 'on' : ''}" data-p="${p.id}">
            <span class="seg-title">${esc(p.label)}</span><span class="seg-sub">${esc(PROVIDER_BLURB[p.id])}</span></button>`,
        ).join('')}
      </div>
    </div>

    <section data-for="anthropic">
      <div class="field">
        <label for="f-key">ANTHROPIC API KEY</label>
        <input id="f-key" type="password" placeholder="${s.hasApiKey ? '•••••••••••••••• (saved)' : 'sk-ant-…'}" autocomplete="off" spellcheck="false" />
        <span class="hint">${esc(anthropicHint)}</span>
      </div>
    </section>

    <section data-for="claude-plan">
      <div class="note">
        KEY uses your plan through <strong>Claude Code’s own sign-in</strong>. It has no login screen of its own and never sees or stores your password or tokens.
        <ol>
          <li>Install Claude Code from <span class="mono">code.claude.com</span> (once).</li>
          <li>In a terminal run <span class="mono">claude</span>, type <span class="mono">/login</span> and sign in with your Claude account.</li>
          <li>Come back and press <strong>CHECK SIGN-IN</strong>.</li>
        </ol>
        Tasks count toward your plan’s usage limits.
      </div>
      <div class="row status-row">
        <button class="btn" id="f-check">CHECK SIGN-IN</button>
        <span class="status-line" id="f-login-status"></span>
      </div>
    </section>

    <section data-for="anthropic claude-plan">
      <div class="field">
        <label for="f-model">CLAUDE MODEL</label>
        <select id="f-model">${claudeModelOptions}</select>
      </div>
    </section>

    <section data-for="openai">
      <div class="field">
        <label for="f-oa-key">OPENAI API KEY</label>
        <input id="f-oa-key" type="password" placeholder="${s.hasOpenaiKey ? '•••••••••••••••• (saved)' : 'sk-…'}" autocomplete="off" spellcheck="false" />
        <span class="hint">${
          s.hasOpenaiKey ? 'A key is saved (encrypted). Leave blank to keep it.' : 'Create one at platform.openai.com → API keys. Stored encrypted on this computer only.'
        }</span>
      </div>
    </section>

    <section data-for="chatgpt">
      <div class="note">
        KEY runs OpenAI’s <strong>Codex</strong> engine, which signs in with your ChatGPT account on <strong>OpenAI’s own sign-in page</strong>. Codex keeps the login; KEY never sees your password or tokens.
        Tasks count toward your ChatGPT plan’s Codex usage limits.
      </div>
      <div class="row status-row">
        <button class="btn primary" id="f-gpt-login">SIGN IN WITH CHATGPT</button>
        <button class="btn" id="f-gpt-check">CHECK SIGN-IN</button>
      </div>
      <div class="status-line" id="f-gpt-status"></div>
    </section>

    <section data-for="openai chatgpt">
      <div class="field">
        <label for="f-oa-model">MODEL <span class="opt">(optional)</span></label>
        <input id="f-oa-model" type="text" value="${esc(s.openaiModel)}" spellcheck="false" placeholder="Leave blank for Codex’s default model" />
        <span class="hint warn-text">The Codex engine can’t pause to ask permission. Instead it’s sandboxed: <em>Ask before acting</em> and <em>Auto-accept edits</em> let it change files only inside the working folder, with no network; <em>Plan only</em> is read-only; <em>Full autonomy</em> removes the sandbox.</span>
      </div>
    </section>

    <section data-for="deepseek">
      <div class="field">
        <label for="f-ds-key">DEEPSEEK API KEY</label>
        <input id="f-ds-key" type="password" placeholder="${s.hasDeepseekKey ? '•••••••••••••••• (saved)' : 'sk-…'}" autocomplete="off" spellcheck="false" />
        <span class="hint">${
          s.hasDeepseekKey ? 'A key is saved (encrypted). Leave blank to keep it.' : 'Create one at platform.deepseek.com → API keys. Stored encrypted on this computer only.'
        }</span>
      </div>
      <div class="field">
        <label for="f-ds-model">DEEPSEEK MODEL</label>
        <input id="f-ds-model" type="text" list="f-ds-models" value="${esc(s.deepseekModel)}" spellcheck="false" />
        <datalist id="f-ds-models">${DEEPSEEK_MODELS.map((m) => `<option value="${m}">`).join('')}</datalist>
        <span class="hint">Type any model name DeepSeek lists if theirs have changed. Web search isn’t available with DeepSeek. The HUD shows your <strong>live spend</strong>, read from your DeepSeek balance.</span>
      </div>
    </section>

    <section data-for="local">
      <div class="field">
        <label for="f-local-url">LOCAL SERVER</label>
        <div class="row">
          ${LOCAL_PRESETS.map((p) => `<button type="button" class="btn small" data-preset="${p.url}">${esc(p.label)}</button>`).join('')}
        </div>
        <input id="f-local-url" type="text" value="${esc(s.localBaseUrl)}" spellcheck="false" placeholder="http://localhost:11434" />
        <span class="hint">Any server that speaks the Anthropic Messages API: Ollama 0.14+, LM Studio 0.4.1+, llama.cpp server, vLLM…</span>
      </div>
      <div class="field">
        <label for="f-local-model">MODEL</label>
        <div class="row">
          <input id="f-local-model" type="text" list="f-local-models" value="${esc(s.localModel)}" spellcheck="false" placeholder="e.g. qwen3-coder" />
          <button class="btn" id="f-detect">DETECT</button>
        </div>
        <datalist id="f-local-models"></datalist>
        <span class="hint" id="f-detect-status">Pick a model that’s good at tool use, with 32k+ context (e.g. Qwen3-Coder, GPT-OSS, Devstral). Small models often struggle with agent work.</span>
      </div>
      <div class="field">
        <label for="f-local-token">ACCESS TOKEN <span class="opt">(optional)</span></label>
        <input id="f-local-token" type="password" placeholder="${s.hasLocalToken ? '•••••••• (saved)' : 'only if your server requires one'}" autocomplete="off" />
      </div>
    </section>

    <div class="field">
      <label for="f-cwd">WORKING FOLDER</label>
      <div class="row"><input id="f-cwd" type="text" value="${esc(s.cwd)}" spellcheck="false" /><button class="btn" id="f-browse">BROWSE</button></div>
      <span class="hint">KEY can read, edit and run commands inside this folder.</span>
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
  let provider: ProviderId = s.provider;

  const showProvider = () => {
    el.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.p === provider));
    el.querySelectorAll<HTMLElement>('section[data-for]').forEach((sec) => {
      sec.hidden = !sec.dataset.for!.split(' ').includes(provider);
    });
  };
  el.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      provider = b.dataset.p as ProviderId;
      showProvider();
    }),
  );
  showProvider();

  // claude plan sign-in check
  $('f-check').addEventListener('click', async () => {
    const line = $('f-login-status');
    line.className = 'status-line';
    line.textContent = 'Asking the Claude engine…';
    const r = await api.checkClaudeLogin();
    line.className = 'status-line ' + (r.signedIn ? 'ok' : 'bad');
    line.textContent = (r.signedIn ? '✓ ' : '✕ ') + r.detail;
  });

  // ChatGPT sign-in through Codex's own flow
  const gptStatus = (r: { signedIn: boolean; detail: string }) => {
    const line = $('f-gpt-status');
    line.className = 'status-line ' + (r.signedIn ? 'ok' : 'bad');
    line.textContent = (r.signedIn ? '✓ ' : '✕ ') + r.detail;
  };
  $('f-gpt-check').addEventListener('click', async () => {
    $('f-gpt-status').className = 'status-line';
    $('f-gpt-status').textContent = 'Asking Codex…';
    gptStatus(await api.checkChatgptLogin());
  });
  $('f-gpt-login').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('f-gpt-login');
    btn.disabled = true;
    $('f-gpt-status').className = 'status-line';
    $('f-gpt-status').textContent = 'Finish signing in on the OpenAI page that just opened in your browser…';
    gptStatus(await api.chatgptLogin());
    btn.disabled = false;
  });

  // local model presets + detection
  el.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      $<HTMLInputElement>('f-local-url').value = b.dataset.preset!;
      void detect();
    }),
  );
  const detect = async () => {
    const status = $('f-detect-status');
    status.className = 'hint';
    status.textContent = 'Looking for models…';
    const token = $<HTMLInputElement>('f-local-token').value.trim();
    const r = await api.listLocalModels($<HTMLInputElement>('f-local-url').value, token || undefined);
    if (!r.ok) {
      status.className = 'hint warn-text';
      status.textContent = r.error ?? 'Couldn’t reach the server.';
      return;
    }
    $('f-local-models').innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join('');
    const input = $<HTMLInputElement>('f-local-model');
    if (!input.value && r.models[0]) input.value = r.models[0];
    status.className = 'hint ok-text';
    status.textContent = r.models.length
      ? `Found ${r.models.length} model${r.models.length === 1 ? '' : 's'}: ${r.models.slice(0, 6).join(', ')}${r.models.length > 6 ? '…' : ''}`
      : 'The server is running but has no models. Download one first (e.g. `ollama pull qwen3-coder`).';
  };
  $('f-detect').addEventListener('click', () => void detect());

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
    const val = (id: string) => $<HTMLInputElement>(id).value.trim();
    const cwd = val('f-cwd');
    const next = await api.saveSettings({
      provider,
      ...(val('f-key') ? { apiKey: val('f-key') } : {}),
      ...(val('f-ds-key') ? { deepseekKey: val('f-ds-key') } : {}),
      ...(val('f-oa-key') ? { openaiKey: val('f-oa-key') } : {}),
      openaiModel: val('f-oa-model'),
      ...(val('f-local-token') ? { localToken: val('f-local-token') } : {}),
      ...(cwd && cwd !== s.cwd ? { cwd } : {}),
      model: $<HTMLSelectElement>('f-model').value,
      deepseekModel: val('f-ds-model'),
      localBaseUrl: val('f-local-url'),
      localModel: val('f-local-model'),
      permissionMode: mode.value as PublicSettings['permissionMode'],
      voice: $<HTMLInputElement>('f-voice').checked,
    });
    close();
    opts.onSaved(next);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !opts.welcome) close();
  });
}
