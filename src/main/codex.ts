import { app } from 'electron';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { Codex, type Thread, type ThreadEvent, type ThreadItem, type ThreadOptions } from '@openai/codex-sdk';
import { classifyTool, isCodexNotice, ROOT_AGENT, unwrapShell, type AppSettings, type ClaudeLoginStatus, type HudEvent } from '../shared/events';
import { buildCodexEnv, codexLoginMethod, codexSafety, describeCodexLogin } from './env';
import { classifyFailure } from '../shared/crew';
import type { RunOutcome } from './agent';

type CodexConfigObject = NonNullable<ConstructorParameters<typeof Codex>[0]>['config'] & object;

export interface CodexRunOptions {
  /** Extra developer instructions (crew roster, shared instruction files...). */
  instructions?: string;
  /** An MCP server to attach, e.g. KEY's crew tools for the advisor. */
  mcp?: { name: string; url: string; headers: Record<string, string> };
}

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

  ownsRequest(): boolean {
    return false; // Codex never asks for permission through the SDK
  }

  newSession(): void {
    this.thread = null;
  }

  async stop(): Promise<void> {
    this.abort?.abort();
  }

  async run(prompt: string, s: AppSettings, opts: CodexRunOptions = {}): Promise<RunOutcome> {
    const t0 = Date.now();
    const empty = { text: '', costUsd: 0, durationMs: 0, turns: 0, inputTokens: 0, outputTokens: 0 };
    if (this.running) return { status: 'failed', failure: 'other', error: 'This model is already busy.', ...empty };
    const found = resolveCodexBinary();
    const safety = codexSafety(s.permissionMode);
    const key = [s.provider, s.cwd, s.openaiModel, s.permissionMode, opts.instructions ?? '', opts.mcp?.url ?? ''].join('|');
    if (key !== this.threadKey) {
      this.thread = null;
      this.threadKey = key;
    }
    this.cwd = s.cwd;
    this.running = true;
    this.abort = new AbortController();
    this.started.clear();
    this.thought.clear();
    let finalText = '';
    let turns = 0;
    let usage = { inputTokens: 0, outputTokens: 0 };
    const errors: string[] = [];
    let completed = false;

    try {
      if (!this.thread) {
        const config: CodexConfigObject = {
          forced_login_method: codexLoginMethod(s.provider),
          // Codex reads AGENTS.md; fall back to CLAUDE.md so both engines share project instructions.
          project_doc_fallback_filenames: ['CLAUDE.md'],
        };
        if (opts.instructions) config.developer_instructions = opts.instructions;
        if (opts.mcp) {
          config.mcp_servers = {
            [opts.mcp.name]: {
              url: opts.mcp.url,
              http_headers: opts.mcp.headers,
              tool_timeout_sec: 7200,
              startup_timeout_sec: 20,
            },
          };
        }
        const codex = new Codex({
          ...(found ? { codexPathOverride: found.bin } : {}),
          env: codexEnv(),
          ...(s.provider === 'openai' ? { apiKey: s.openaiKey } : {}),
          config,
        });
        const threadOpts: ThreadOptions = {
          ...(s.openaiModel ? { model: s.openaiModel } : {}),
          workingDirectory: s.cwd,
          skipGitRepoCheck: true,
          approvalPolicy: 'never',
          sandboxMode: safety.sandboxMode,
          networkAccessEnabled: safety.networkAccessEnabled,
          webSearchMode: 'live',
        };
        this.thread = codex.startThread(threadOpts);
      }
      const { events } = await this.thread.runStreamed(prompt, { signal: this.abort.signal });
      for await (const ev of events) {
        const r = this.handle(ev, s);
        if (r.text) finalText = r.text;
        if (r.fatal) errors.push(r.fatal);
        if (ev.type === 'turn.started') turns++;
        if (ev.type === 'turn.completed') {
          completed = true;
          usage = { inputTokens: ev.usage.input_tokens, outputTokens: ev.usage.output_tokens + (ev.usage.reasoning_output_tokens ?? 0) };
        }
        if (ev.type === 'turn.failed') errors.push(ev.error.message);
      }
    } catch (err) {
      if (!this.abort?.signal.aborted) errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      // close any tool calls left open by an abort or failure
      for (const id of this.started) this.emit({ kind: 'tool_end', id, isError: true, summary: 'Stopped' });
      this.started.clear();
      this.running = false;
    }
    const stopped = this.abort?.signal.aborted ?? false;
    this.abort = null;
    const base = { text: finalText, costUsd: 0, durationMs: Date.now() - t0, turns: Math.max(1, turns), ...usage };
    if (stopped) return { status: 'stopped', ...base };
    if (completed && !errors.length) return { status: 'ok', ...base };
    this.thread = null; // don't resume a broken thread
    const error = errors.join('\n') || 'Codex stopped without an answer.';
    const failure = classifyFailure(error);
    const hint =
      s.provider === 'chatgpt' && failure === 'unavailable'
        ? '\n\nKEY is set to use your ChatGPT plan, but Codex isn’t signed in. Open CONFIG → Connections → ChatGPT → SIGN IN WITH CHATGPT.'
        : '';
    return { status: 'failed', failure, error: error + hint, ...base };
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

  private handle(ev: ThreadEvent, s: AppSettings): { text?: string; fatal?: string } {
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
        if (isCodexNotice(ev.message)) {
          this.emit({ kind: 'notice', message: ev.message });
          return {};
        }
        return { fatal: ev.message };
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

/**
 * Read the ChatGPT plan's usage windows from Codex (its app-server protocol:
 * initialize → initialized → account/rateLimits/read). Returns the raw result,
 * or an error message (e.g. not signed in).
 */
export function readChatgptRateLimits(timeoutMs = 15000): Promise<{ result?: unknown; error?: string }> {
  const found = resolveCodexBinary();
  if (!found) return Promise.resolve({ error: 'The Codex engine is missing from this build.' });
  return new Promise((resolve) => {
    const child = spawn(found.bin, ['app-server'], { env: codexEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    let done = false;
    const finish = (r: { result?: unknown; error?: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ error: 'Codex did not answer in time.' }), timeoutMs);
    const send = (o: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
    child.on('error', (e) => finish({ error: e.message }));
    child.on('close', () => finish({ error: 'Codex exited before answering.' }));
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: { id?: number; result?: unknown; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
        } else if (msg.id === 2) {
          finish(msg.error ? { error: msg.error.message ?? 'error' } : { result: msg.result });
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'key_hud', title: 'KEY', version: app.getVersion() }, capabilities: null } });
  });
}
