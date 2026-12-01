import { app } from 'electron';
import { query, type Query, type SDKMessage, type PermissionResult, type PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { activeModel, classifyTool, ROOT_AGENT, type HudEvent, type PermissionDecision, type AppSettings, type ProviderId } from '../shared/events';
import { buildEnv, resolveClaudeBinary, unsupportedTools } from './providers';
import { SpendMeter } from './spend';

const LOGIN_HINT =
  'KEY is set to use your Claude plan, but the Claude engine isn’t signed in. Open a terminal, run `claude`, type `/login` and sign in with your Claude account, then try again. (Need Claude Code? See code.claude.com.)';

type Emit = (e: HudEvent) => void;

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

export class AgentRunner {
  private emit: Emit;
  private active: Query | null = null;
  private abort: AbortController | null = null;
  private sessionId: string | null = null;
  private pending = new Map<string, PendingPermission>();
  private reqCounter = 0;
  private cwd = '';
  private provider: ProviderId = 'anthropic';
  private sessionProvider: ProviderId | null = null;
  private meter: SpendMeter;

  constructor(emit: Emit) {
    this.emit = emit;
    this.meter = new SpendMeter(emit);
  }

  get running(): boolean {
    return this.active !== null;
  }

  newSession(): void {
    this.sessionId = null;
    this.sessionProvider = null;
    this.meter.reset();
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

  async run(prompt: string, settings: AppSettings): Promise<void> {
    if (this.active) {
      this.emit({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
      return;
    }
    this.cwd = settings.cwd;
    this.provider = settings.provider;
    // A conversation can't hop between providers: their transcripts aren't interchangeable.
    if (this.sessionProvider && this.sessionProvider !== settings.provider) this.sessionId = null;
    this.sessionProvider = settings.provider;
    this.abort = new AbortController();
    const env = buildEnv(settings);
    const disallowed = unsupportedTools(settings);

    const bypass = settings.permissionMode === 'bypassPermissions';
    this.emit({ kind: 'status', state: 'running' });
    if (settings.provider === 'deepseek') await this.meter.begin(settings.deepseekKey);

    try {
      const q = query({
        prompt,
        options: {
          cwd: settings.cwd,
          model: activeModel(settings),
          permissionMode: settings.permissionMode,
          allowDangerouslySkipPermissions: bypass,
          systemPrompt: { type: 'preset', preset: 'claude_code' },
          tools: { type: 'preset', preset: 'claude_code' },
          // Native builds leave the dedicated search tools off unless asked for;
          // they're read-only, and they map cleanly onto the 3D file graph.
          allowedTools: ['Grep', 'Glob'],
          ...(disallowed.length ? { disallowedTools: disallowed } : {}),
          settingSources: ['user', 'project', 'local'],
          abortController: this.abort,
          env,
          pathToClaudeCodeExecutable: resolveClaudeBinary(),
          ...(this.sessionId ? { resume: this.sessionId } : {}),
          canUseTool: (toolName, input, opts) =>
            new Promise<PermissionResult>((resolve) => {
              const requestId = `perm-${++this.reqCounter}`;
              this.pending.set(requestId, { resolve, suggestions: opts.suggestions, input });
              opts.signal.addEventListener('abort', () => {
                if (this.pending.delete(requestId)) {
                  this.emit({ kind: 'permission_cancelled', requestId });
                  resolve({ behavior: 'deny', message: 'Cancelled.' });
                }
              });
              const o = opts as typeof opts & { title?: string; description?: string };
              this.emit({ kind: 'status', state: 'waiting' });
              this.emit({
                kind: 'permission_request',
                requestId,
                toolName,
                input,
                title: o.title,
                description: o.description,
                canRemember: Boolean(opts.suggestions?.length),
              });
            }),
          stderr: (d) => {
            if (!app.isPackaged) process.stderr.write(d);
          },
        },
      });
      this.active = q;
      for await (const msg of q) this.handle(msg);
      this.emit({ kind: 'status', state: 'idle' });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const message = this.provider === 'claude-plan' && /log ?in|auth|credential|401/i.test(raw) ? `${raw}\n\n${LOGIN_HINT}` : raw;
      this.emit({ kind: 'error', message });
      this.emit({ kind: 'status', state: 'error', note: message });
    } finally {
      if (settings.provider === 'deepseek') this.meter.end();
      this.active = null;
      this.abort = null;
    }
  }

  private handle(msg: SDKMessage): void {
    switch (msg.type) {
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
          const hint = this.provider === 'claude-plan' && (msg.error === 'authentication_failed' || msg.error === 'oauth_org_not_allowed') ? `\n\n${LOGIN_HINT}` : '';
          this.emit({ kind: 'error', message: `API error: ${msg.error}${hint}` });
        }
        for (const block of msg.message.content) {
          if (block.type === 'text' && block.text.trim()) {
            this.emit({ kind: 'text', agentId, text: block.text });
            if (this.provider === 'claude-plan' && /not logged in|please run \/login/i.test(block.text)) {
              this.emit({ kind: 'error', message: LOGIN_HINT });
            }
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
        this.emit({
          kind: 'result',
          success,
          text: msg.subtype === 'success' ? msg.result : msg.errors.join('\n') || msg.subtype,
          costUsd: msg.total_cost_usd,
          durationMs: msg.duration_ms,
          turns: msg.num_turns,
          inputTokens:
            (msg.usage.input_tokens ?? 0) +
            (msg.usage.cache_read_input_tokens ?? 0) +
            (msg.usage.cache_creation_input_tokens ?? 0),
          outputTokens: msg.usage.output_tokens ?? 0,
        });
        return;
      }
      default:
        return;
    }
  }
}
