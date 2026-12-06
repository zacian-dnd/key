import { app } from 'electron';
import {
  query,
  type McpServerConfig,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKRateLimitInfo,
} from '@anthropic-ai/claude-agent-sdk';
import { activeModel, classifyTool, ROOT_AGENT, type AppSettings, type HudEvent, type PermissionDecision, type ProviderId } from '../shared/events';
import { classifyFailure, type FailureKind } from '../shared/crew';
import { buildEnv, resolveClaudeBinary, unsupportedTools } from './providers';

const LOGIN_HINT =
  'KEY is set to use your Claude plan, but the Claude engine isn’t signed in. Open a terminal, run `claude`, type `/login` and sign in with your Claude account, then try again. (Need Claude Code? See code.claude.com.)';

type Emit = (e: HudEvent) => void;

export interface RunOptions {
  /** Extra system instructions (crew roster, shared instruction files...). */
  appendSystem?: string;
  /** Extra MCP servers, e.g. KEY's crew tools for the advisor. */
  mcpServers?: Record<string, McpServerConfig>;
  /** Tools to allow without a permission prompt (e.g. the crew tools). */
  allowTools?: string[];
  /** Plan rate-limit information as the engine reports it. */
  onRateLimit?: (info: SDKRateLimitInfo) => void;
  /** Tools this run may not use (e.g. a read-only reviewer). */
  disallowTools?: string[];
  /** Local plugin folders to load (KEY's skill library is one). */
  plugins?: string[];
}

export interface RunOutcome {
  status: 'ok' | 'failed' | 'stopped';
  failure?: FailureKind;
  error?: string;
  text: string;
  costUsd: number;
  durationMs: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
}

interface PendingPermission {
  resolve: (r: PermissionResult) => void;
  suggestions?: PermissionUpdate[];
  input: Record<string, unknown>;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b: { type?: string; text?: string }) => (b?.type === 'text' ? b.text ?? '' : b?.type === 'image' ? '[image]' : ''))
      .join('\n');
  }
  return '';
}

/**
 * Runs tasks on the Claude Code engine (Agent SDK) for one crew member. Keeps
 * that member's conversation so follow-ups resume it. Emits HUD events; the
 * orchestrator decides what reaches the screen and when to fail over.
 */
export class AgentRunner {
  private active: Query | null = null;
  private abort: AbortController | null = null;
  private sessionId: string | null = null;
  private pending = new Map<string, PendingPermission>();
  private reqCounter = 0;
  private cwd = '';
  private provider: ProviderId = 'anthropic';
  private sessionProvider: ProviderId | null = null;
  private sessionCwd: string | null = null;
  private errors: string[] = [];
  private errorCode: string | undefined;
  private result: Omit<RunOutcome, 'status'> | null = null;
  private stopped = false;
  private onRateLimit?: (info: SDKRateLimitInfo) => void;

  constructor(
    private emit: Emit,
    /** Unique per runner; prefixes permission request ids so answers reach the right run. */
    readonly tag: string,
  ) {}

  get running(): boolean {
    return this.active !== null;
  }

  newSession(): void {
    this.sessionId = null;
    this.sessionProvider = null;
    this.sessionCwd = null;
  }

  ownsRequest(requestId: string): boolean {
    return this.pending.has(requestId);
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    if (decision === 'deny') {
      p.resolve({ behavior: 'deny', message: 'The user denied this action from the KEY console.' });
    } else {
      p.resolve({
        behavior: 'allow',
        updatedInput: p.input,
        ...(decision === 'allow_always' && p.suggestions?.length ? { updatedPermissions: p.suggestions } : {}),
      });
    }
    if (this.pending.size === 0 && this.active) this.emit({ kind: 'status', state: 'running' });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'Stopped by user.', interrupt: true });
      this.emit({ kind: 'permission_cancelled', requestId: id });
    }
    this.pending.clear();
    try {
      await this.active?.interrupt();
    } catch {
      this.abort?.abort();
    }
  }

  async run(prompt: string, settings: AppSettings, opts: RunOptions = {}): Promise<RunOutcome> {
    const t0 = Date.now();
    const empty = { text: '', costUsd: 0, durationMs: 0, turns: 0, inputTokens: 0, outputTokens: 0 };
    if (this.active) return { status: 'failed', failure: 'other', error: 'This model is already busy.', ...empty };
    this.cwd = settings.cwd;
    this.provider = settings.provider;
    this.errors = [];
    this.errorCode = undefined;
    this.result = null;
    this.stopped = false;
    this.onRateLimit = opts.onRateLimit;
    // A conversation can't hop between providers: their transcripts aren't interchangeable.
    if (this.sessionProvider && this.sessionProvider !== settings.provider) this.sessionId = null;
    // …nor between folders (each mission runs in its own worktree)
    if (this.sessionCwd && this.sessionCwd !== settings.cwd) this.sessionId = null;
    this.sessionProvider = settings.provider;
    this.sessionCwd = settings.cwd;
    this.abort = new AbortController();
    const disallowed = [...unsupportedTools(settings), ...(opts.disallowTools ?? [])];
    const bypass = settings.permissionMode === 'bypassPermissions';

    try {
      const q = query({
        prompt,
        options: {
          cwd: settings.cwd,
          model: activeModel(settings),
          permissionMode: settings.permissionMode,
          allowDangerouslySkipPermissions: bypass,
          systemPrompt: { type: 'preset', preset: 'claude_code', ...(opts.appendSystem ? { append: opts.appendSystem } : {}) },
          tools: { type: 'preset', preset: 'claude_code' },
          // Native builds leave the dedicated search tools off unless asked for;
          // they're read-only, and they map cleanly onto the 3D file graph.
          allowedTools: ['Grep', 'Glob', ...(opts.allowTools ?? [])],
          ...(disallowed.length ? { disallowedTools: disallowed } : {}),
          ...(opts.mcpServers ? { mcpServers: opts.mcpServers } : {}),
          settingSources: ['user', 'project', 'local'],
          ...(opts.plugins?.length ? { plugins: opts.plugins.map((p) => ({ type: 'local' as const, path: p })) } : {}),
          abortController: this.abort,
          env: { ...buildEnv(settings), MCP_TOOL_TIMEOUT: String(2 * 60 * 60 * 1000) },
          pathToClaudeCodeExecutable: resolveClaudeBinary(),
          ...(this.sessionId ? { resume: this.sessionId } : {}),
          canUseTool: (toolName, input, o) =>
            new Promise<PermissionResult>((resolve) => {
              const requestId = `${this.tag}:perm-${++this.reqCounter}`;
              this.pending.set(requestId, { resolve, suggestions: o.suggestions, input });
              o.signal.addEventListener('abort', () => {
                if (this.pending.delete(requestId)) {
                  this.emit({ kind: 'permission_cancelled', requestId });
                  resolve({ behavior: 'deny', message: 'Cancelled.' });
                }
              });
              const extra = o as typeof o & { title?: string; description?: string };
              this.emit({ kind: 'status', state: 'waiting' });
              this.emit({
                kind: 'permission_request',
                requestId,
                toolName,
                input,
                title: extra.title,
                description: extra.description,
                canRemember: Boolean(o.suggestions?.length),
              });
            }),
          stderr: (d) => {
            if (!app.isPackaged) process.stderr.write(d);
          },
        },
      });
      this.active = q;
      for await (const msg of q) this.handle(msg);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (!this.stopped) this.errors.push(raw);
    } finally {
      this.active = null;
      this.abort = null;
    }

    const base = this.result ?? { ...empty, durationMs: Date.now() - t0 };
    if (this.stopped) return { status: 'stopped', ...base };
    const failed = this.errors.length > 0 || (this.result === null && !this.stopped);
    if (!failed) return { status: 'ok', ...base };
    const error = this.errors.join('\n') || 'The model stopped without an answer.';
    const failure = classifyFailure(error, this.errorCode);
    const withHint = this.provider === 'claude-plan' && failure === 'unavailable' ? `${error}\n\n${LOGIN_HINT}` : error;
    return { status: 'failed', failure, error: withHint, ...base };
  }

  private handle(msg: SDKMessage): void {
    switch (msg.type) {
      case 'rate_limit_event':
        this.onRateLimit?.(msg.rate_limit_info);
        if (msg.rate_limit_info.status === 'rejected') this.errorCode ??= 'rate_limit';
        return;
      case 'system': {
        if (msg.subtype === 'api_retry') {
          const where = { deepseek: 'DeepSeek', local: 'the local model server' }[this.provider as string] ?? 'the API';
          const why = msg.error_status ? `HTTP ${msg.error_status}` : msg.error === 'unknown' ? 'no connection' : msg.error;
          this.emit({
            kind: 'notice',
            message: `Can't reach ${where} (${why}) · retry ${msg.attempt}/${msg.max_retries} in ${Math.round(msg.retry_delay_ms / 1000)}s`,
          });
          return;
        }
        if (msg.subtype === 'init') {
          this.sessionId = msg.session_id;
          this.cwd = msg.cwd || this.cwd;
          this.emit({
            kind: 'session',
            sessionId: msg.session_id,
            model: msg.model,
            cwd: msg.cwd,
            tools: msg.tools,
            permissionMode: msg.permissionMode,
            provider: this.provider,
          });
        }
        return;
      }
      case 'assistant': {
        const agentId = msg.parent_tool_use_id ?? ROOT_AGENT;
        if (msg.error) {
          this.errorCode = msg.error;
          this.errors.push(`API error: ${msg.error}`);
        }
        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text.trim()) {
            this.emit({ kind: 'text', agentId, text: block.text });
            if (msg.error) this.errors.push(block.text);
          } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
            this.emit({ kind: 'thinking', agentId });
          } else if (block.type === 'tool_use') {
            const input = (block.input ?? {}) as Record<string, unknown>;
            const { op, target } = classifyTool(block.name, input, this.cwd);
            this.emit({ kind: 'tool_start', id: block.id, agentId, name: block.name, op, target, input });
            if (block.name === 'Task' || block.name === 'Agent') {
              this.emit({
                kind: 'agent_spawn',
                id: block.id,
                parentId: agentId,
                description: String(input.description ?? input.subagent_type ?? 'subagent'),
                subagentType: typeof input.subagent_type === 'string' ? input.subagent_type : undefined,
              });
            }
            if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
              this.emit({ kind: 'todos', todos: input.todos as never });
            }
          }
        }
        return;
      }
      case 'user': {
        const content = msg.message.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (typeof block === 'object' && block && block.type === 'tool_result') {
            const text = toolResultText(block.content);
            this.emit({
              kind: 'tool_end',
              id: block.tool_use_id,
              isError: Boolean(block.is_error),
              summary: text.length > 4000 ? text.slice(0, 4000) + '\n…' : text,
            });
          }
        }
        return;
      }
      case 'result': {
        const success = msg.subtype === 'success' && !msg.is_error;
        const text = msg.subtype === 'success' ? msg.result : msg.errors.join('\n') || msg.subtype;
        if (!success && !this.stopped) this.errors.push(text);
        this.result = {
          text,
          costUsd: msg.total_cost_usd,
          durationMs: msg.duration_ms,
          turns: msg.num_turns,
          inputTokens: (msg.usage.input_tokens ?? 0) + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0),
          outputTokens: msg.usage.output_tokens ?? 0,
        };
        return;
      }
      default:
        return;
    }
  }
}
