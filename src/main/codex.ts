import { app } from 'electron';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { Codex, type Thread, type ThreadEvent, type ThreadItem, type ThreadOptions } from '@openai/codex-sdk';
import { classifyTool, isCodexNotice, ROOT_AGENT, unwrapShell, type AppSettings, type ClaudeLoginStatus, type HudEvent } from '../shared/events';
import { buildCodexEnv, codexLoginMethod, codexSafety, describeCodexLogin } from './env';

type Emit = (e: HudEvent) => void;
const require = createRequire(import.meta.url);

const TRIPLES: Record<string, Record<string, string>> = {
  darwin: { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  linux: { x64: 'x86_64-unknown-linux-musl', arm64: 'aarch64-unknown-linux-musl' },
};

/**
 * Locate the bundled Codex engine. In a packaged app it lives in
 * app.asar.unpacked (see electron-builder.yml), which the SDK can't find on its own.
 */
export function resolveCodexBinary(): { bin: string; pathDir: string } | null {
  const triple = TRIPLES[process.platform]?.[process.arch];
  if (!triple) return null;
  try {
    const codexPkg = require.resolve('@openai/codex/package.json');
    const platPkg = createRequire(codexPkg).resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
    let root = path.join(path.dirname(platPkg), 'vendor', triple);
    if (app.isPackaged) root = root.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    const bin = path.join(root, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
    return fs.existsSync(bin) ? { bin, pathDir: path.join(root, 'codex-path') } : null;
  } catch {
    return null;
  }
}

function codexEnv(): Record<string, string> {
  const env = buildCodexEnv(process.env);
  const found = resolveCodexBinary();
  if (found && fs.existsSync(found.pathDir)) {
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    env[key] = [found.pathDir, env[key]].filter(Boolean).join(path.delimiter);
  }
  return env;
}

function runCli(args: string[], timeoutMs: number, onOutput?: (chunk: string) => void): Promise<{ out: string; code: number | null }> {
  const found = resolveCodexBinary();
  if (!found) return Promise.resolve({ out: 'The Codex engine is missing from this build.', code: 1 });
  return new Promise((resolve) => {
    const child = spawn(found.bin, args, { env: codexEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (d: Buffer) => {
      out += d.toString();
      onOutput?.(d.toString());
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ out: e.message, code: 1 });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ out, code });
    });
  });
}

/** Ask Codex whether it's signed in with ChatGPT. Codex reads its own auth file; KEY only sees the status text. */
export async function checkChatgptLogin(): Promise<ClaudeLoginStatus> {
  const { out, code } = await runCli(['login', 'status'], 20000);
  return describeCodexLogin(out, code);
}

/**
 * Start Codex's own ChatGPT sign-in: it opens OpenAI's page in the browser and
 * stores the result itself. Resolves when the user finishes (or after 5 minutes).
 */
export async function chatgptLogin(emit: Emit): Promise<ClaudeLoginStatus> {
  let sent = false;
  await runCli(['login'], 5 * 60_000, (chunk) => {
    // Codex opens the browser itself; pass the link along as a fallback.
    const url = chunk.match(/https:\/\/auth\.openai\.com\/[^\s"']+/)?.[0];
    if (url && !sent) {
      sent = true;
      emit({ kind: 'login_url', url });
    }
  });
  return checkChatgptLogin();
}

/** Runs tasks on OpenAI's Codex engine and translates its events into HUD events. */
export class CodexRunner {
  private thread: Thread | null = null;
  private threadKey = '';
  private abort: AbortController | null = null;
  private started = new Set<string>();
  private thought = new Set<string>();
  private cwd = '';
  running = false;

  constructor(private emit: Emit) {}

  newSession(): void {
    this.thread = null;
  }

  async stop(): Promise<void> {
    this.abort?.abort();
  }

  async run(prompt: string, s: AppSettings): Promise<void> {
    if (this.running) {
      this.emit({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
      return;
    }
    const found = resolveCodexBinary();
    const safety = codexSafety(s.permissionMode);
    const key = [s.provider, s.cwd, s.openaiModel, s.permissionMode].join('|');
    if (key !== this.threadKey) {
      this.thread = null;
      this.threadKey = key;
    }
    this.cwd = s.cwd;
    this.running = true;
    this.abort = new AbortController();
    this.started.clear();
    this.thought.clear();
    const t0 = Date.now();
    let finalText = '';
    let turns = 0;
    let finished = false;
    this.emit({ kind: 'status', state: 'running' });

    try {
      if (!this.thread) {
        const codex = new Codex({
          ...(found ? { codexPathOverride: found.bin } : {}),
          env: codexEnv(),
          ...(s.provider === 'openai' ? { apiKey: s.openaiKey } : {}),
          config: { forced_login_method: codexLoginMethod(s.provider) },
        });
        const opts: ThreadOptions = {
          ...(s.openaiModel ? { model: s.openaiModel } : {}),
          workingDirectory: s.cwd,
          skipGitRepoCheck: true,
          approvalPolicy: 'never',
          sandboxMode: safety.sandboxMode,
          networkAccessEnabled: safety.networkAccessEnabled,
          webSearchMode: 'live',
        };
        this.thread = codex.startThread(opts);
      }
      const { events } = await this.thread.runStreamed(prompt, { signal: this.abort.signal });
      for await (const ev of events) {
        const r = this.handle(ev, s);
        if (r.text) finalText = r.text;
        if (ev.type === 'turn.started') turns++;
        if (ev.type === 'turn.completed') {
          finished = true;
          this.emit({
            kind: 'result',
            success: true,
            text: finalText,
            costUsd: 0,
            durationMs: Date.now() - t0,
            turns: Math.max(1, turns),
            inputTokens: ev.usage.input_tokens,
            outputTokens: ev.usage.output_tokens + (ev.usage.reasoning_output_tokens ?? 0),
          });
        }
        if (ev.type === 'turn.failed') {
          finished = true;
          this.emit({ kind: 'result', success: false, text: ev.error.message, costUsd: 0, durationMs: Date.now() - t0, turns: Math.max(1, turns), inputTokens: 0, outputTokens: 0 });
        }
      }
      this.emit({ kind: 'status', state: 'idle' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.abort?.signal.aborted) {
        this.emit({ kind: 'status', state: 'idle', note: 'Stopped' });
      } else {
        const hint =
          s.provider === 'chatgpt' && /login|auth|401|unauthori/i.test(msg)
            ? '\n\nKEY is set to use your ChatGPT plan, but Codex isn’t signed in. Open CONFIG → My ChatGPT plan → SIGN IN WITH CHATGPT.'
            : '';
        this.emit({ kind: 'error', message: msg + hint });
        this.emit({ kind: 'status', state: 'error', note: msg });
      }
      if (!finished) this.thread = null; // don't resume a broken thread
    } finally {
      // close any tool calls left open by an abort
      for (const id of this.started) this.emit({ kind: 'tool_end', id, isError: true, summary: 'Stopped' });
      this.started.clear();
      this.running = false;
      this.abort = null;
    }
  }

  private start(id: string, name: string, input: Record<string, unknown>): void {
    if (this.started.has(id)) return;
    this.started.add(id);
    const { op, target } = classifyTool(name, input, this.cwd);
    this.emit({ kind: 'tool_start', id, agentId: ROOT_AGENT, name, op, target, input });
  }

  private end(id: string, isError: boolean, summary: string): void {
    if (!this.started.delete(id)) return;
    this.emit({ kind: 'tool_end', id, isError, summary: summary.length > 4000 ? summary.slice(0, 4000) + '\n…' : summary });
  }

  private handle(ev: ThreadEvent, s: AppSettings): { text?: string } {
    switch (ev.type) {
      case 'thread.started':
        this.emit({
          kind: 'session',
          sessionId: ev.thread_id,
          model: s.openaiModel || 'Codex default',
          cwd: this.cwd,
          tools: [],
          permissionMode: codexSafety(s.permissionMode).sandboxMode,
          provider: s.provider,
        });
        return {};
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.item(ev.item, ev.type === 'item.completed');
      case 'error':
        this.emit(isCodexNotice(ev.message) ? { kind: 'notice', message: ev.message } : { kind: 'error', message: ev.message });
        return {};
      default:
        return {};
    }
  }

  private item(it: ThreadItem, done: boolean): { text?: string } {
    switch (it.type) {
      case 'agent_message':
        if (done && it.text.trim()) {
          this.emit({ kind: 'text', agentId: ROOT_AGENT, text: it.text });
          return { text: it.text };
        }
        return {};
      case 'reasoning':
        if (!this.thought.has(it.id)) {
          this.thought.add(it.id);
          this.emit({ kind: 'thinking', agentId: ROOT_AGENT });
        }
        return {};
      case 'command_execution': {
        const command = unwrapShell(it.command);
        this.start(it.id, 'Bash', { command });
        if (done || it.status !== 'in_progress') {
          const failed = it.status === 'failed' || (it.exit_code !== undefined && it.exit_code !== 0);
          this.end(it.id, failed, it.aggregated_output || (it.exit_code !== undefined ? `exit code ${it.exit_code}` : ''));
        }
        return {};
      }
      case 'file_change':
        if (!done) return {};
        it.changes.forEach((c, i) => {
          const id = `${it.id}:${i}`;
          const name = c.kind === 'add' ? 'Write' : 'Edit';
          this.start(id, name, { file_path: c.path, change: c.kind });
          this.end(id, it.status === 'failed', `${c.kind === 'add' ? 'Created' : c.kind === 'delete' ? 'Deleted' : 'Updated'} ${c.path}`);
        });
        return {};
      case 'mcp_tool_call': {
        const args = (it.arguments && typeof it.arguments === 'object' ? it.arguments : { arguments: it.arguments }) as Record<string, unknown>;
        this.start(it.id, `mcp__${it.server}__${it.tool}`, args);
        if (done || it.status !== 'in_progress') {
          const text =
            it.error?.message ??
            (it.result?.content ?? [])
              .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : `[${c.type}]`))
              .join('\n');
          this.end(it.id, it.status === 'failed', text);
        }
        return {};
      }
      case 'web_search':
        this.start(it.id, 'WebSearch', { query: it.query });
        if (done) this.end(it.id, false, `Searched: ${it.query}`);
        return {};
      case 'todo_list': {
        let current = false;
        this.emit({
          kind: 'todos',
          todos: it.items.map((t) => {
            if (t.completed) return { content: t.text, status: 'completed' as const };
            const status = current ? ('pending' as const) : ('in_progress' as const);
            current = true;
            return { content: t.text, status };
          }),
        });
        return {};
      }
      case 'error':
        this.emit(isCodexNotice(it.message) ? { kind: 'notice', message: it.message } : { kind: 'error', message: it.message });
        return {};
    }
  }
}
