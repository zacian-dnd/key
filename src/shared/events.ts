// Normalized events that flow from the agent backend (main process) to the HUD.
// The demo simulator in the renderer emits the same shapes.

import type { CrewMember, CrewMode, CrewStatus } from './crew.ts';
import type { MissionInfo, MissionPrefs, ReplayFrame, ReplaySummary } from './missions.ts';

export type TargetKind = 'file' | 'dir' | 'command' | 'web' | 'mcp' | 'agent' | 'other';

export type ToolOp = 'read' | 'write' | 'search' | 'exec' | 'fetch' | 'plan' | 'spawn' | 'other';

export interface ToolTarget {
  kind: TargetKind;
  /** Stable key used for the 3D node (e.g. a relative path or a host). */
  key: string;
  /** Short label for display. */
  label: string;
  /** Longer detail (full path, full command, url...). */
  detail?: string;
}

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

export type HudEvent =
  | { kind: 'session'; sessionId: string; model: string; cwd: string; tools: string[]; permissionMode: string; provider?: ProviderId }
  | { kind: 'status'; state: 'idle' | 'running' | 'waiting' | 'error'; note?: string }
  /** `who` = the crew member (model) that produced the event, when KEY knows it. */
  | { kind: 'text'; agentId: string; text: string; who?: string }
  | { kind: 'thinking'; agentId: string; who?: string }
  | {
      kind: 'tool_start';
      id: string;
      agentId: string;
      name: string;
      op: ToolOp;
      target: ToolTarget;
      input: Record<string, unknown>;
      who?: string;
    }
  | { kind: 'tool_end'; id: string; isError: boolean; summary: string }
  | { kind: 'agent_spawn'; id: string; parentId: string; description: string; subagentType?: string }
  | { kind: 'todos'; todos: TodoItem[] }
  | {
      kind: 'result';
      success: boolean;
      text: string;
      costUsd: number;
      durationMs: number;
      turns: number;
      inputTokens: number;
      outputTokens: number;
    }
  | { kind: 'error'; message: string }
  | {
      kind: 'permission_request';
      requestId: string;
      toolName: string;
      input: Record<string, unknown>;
      title?: string;
      description?: string;
      canRemember: boolean;
    }
  | { kind: 'permission_cancelled'; requestId: string }
  /** Live money spent this session, measured from the provider's account balance. */
  | { kind: 'spend'; amount: number; currency: string; balance?: number }
  /** A non-fatal engine message (reconnecting, fallbacks...). */
  | { kind: 'notice'; message: string }
  | { kind: 'update'; version: string; url: string }
  /** OpenAI's sign-in page, in case Codex couldn't open the browser itself. */
  | { kind: 'login_url'; url: string }
  /** Who is on the crew, who's working, and how much usage each has left. */
  | { kind: 'crew'; members: CrewStatus[]; activeId: string | null; mode: CrewMode }
  /** Work moved from one model to another (failover). */
  | { kind: 'handoff'; from: string; to: string; reason: string }
  /** A task was given (from the desktop or the phone). */
  | { kind: 'operator'; text: string; source: 'desktop' | 'phone' }
  /** Phone Link status changed (e.g. a phone connected). */
  | { kind: 'remote'; clients: number }
  /** The active project changed (e.g. switched from the phone). */
  | { kind: 'project'; activeProjectId: string }
  /** The project's current mission branch: checkpoints, review, apply status. */
  | { kind: 'mission'; projectId: string; mission: MissionInfo | null }
  /** Cross review progress. */
  | { kind: 'review'; stage: 'start' | 'verdict'; reviewer: string; author: string; round: number; approved?: boolean; findings?: string }
  /** Smart routing picked a model for this task. */
  | { kind: 'routed'; member: string; category: string; reason: string };

export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

export type PermissionModeChoice = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';

export type ProviderId = 'anthropic' | 'claude-plan' | 'openai' | 'chatgpt' | 'deepseek' | 'local';

/** Which agent engine runs a provider: Claude Code (Agent SDK) or OpenAI Codex (Codex SDK). */
export function engineFor(p: ProviderId): 'claude' | 'codex' {
  return p === 'openai' || p === 'chatgpt' ? 'codex' : 'claude';
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  short: string;
  /** How usage is paid for — drives how the HUD shows cost. */
  billing: 'api' | 'plan' | 'external' | 'metered' | 'free';
}

export const PROVIDERS: ProviderInfo[] = [
  { id: 'anthropic', label: 'Anthropic API key', short: 'ANTHROPIC API', billing: 'api' },
  { id: 'claude-plan', label: 'My Claude plan (Pro / Max)', short: 'CLAUDE PLAN', billing: 'plan' },
  { id: 'openai', label: 'OpenAI API key', short: 'OPENAI API', billing: 'external' },
  { id: 'chatgpt', label: 'My ChatGPT plan (Plus / Pro)', short: 'CHATGPT PLAN', billing: 'plan' },
  { id: 'deepseek', label: 'DeepSeek', short: 'DEEPSEEK', billing: 'metered' },
  { id: 'local', label: 'Local model (Ollama, LM Studio, llama.cpp…)', short: 'LOCAL', billing: 'free' },
];

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';

export const LOCAL_PRESETS: { id: string; label: string; url: string }[] = [
  { id: 'ollama', label: 'Ollama', url: 'http://localhost:11434' },
  { id: 'lmstudio', label: 'LM Studio', url: 'http://localhost:1234' },
  { id: 'llamacpp', label: 'llama.cpp server', url: 'http://localhost:8080' },
];

export interface AppSettings {
  provider: ProviderId;
  /** Anthropic API key (provider: anthropic). */
  apiKey: string;
  /** Claude model, used by the anthropic and claude-plan providers. */
  model: string;
  /** OpenAI API key (provider: openai). */
  openaiKey: string;
  /** Codex model for openai/chatgpt; empty = Codex's default. */
  openaiModel: string;
  deepseekKey: string;
  deepseekModel: string;
  localBaseUrl: string;
  localModel: string;
  /** Optional token for local servers that require one. */
  localToken: string;
  permissionMode: PermissionModeChoice;
  cwd: string;
  voice: boolean;
  /** The models KEY can use, in failover order. */
  crew: CrewMember[];
  /** The member that leads (and, in advisor mode, delegates). */
  advisorId: string | null;
  crewMode: CrewMode;
  /** Hand work to the next member when one runs out of usage or is unreachable. */
  failover: boolean;
  /** Checkpoints, cross review, instruction sync, compression (per project). */
  mission: MissionPrefs;
  /** Every project (a star system in the galaxy view), each with its own folder and crew. */
  projects: ProjectInfo[];
  /** Skills (by name) the user switched off. */
  skillsOff: string[];
  activeProjectId: string;
  /** Phone Link: serve the phone remote on this computer's network. */
  remoteEnabled: boolean;
  remotePort: number;
  /** Pairing key a phone needs (secret). */
  remoteToken: string;
  /** Optional ntfy.sh topic for phone alerts ('' = off). */
  ntfyTopic: string;
}

export interface RemoteUrl {
  kind: 'tailscale' | 'lan' | 'local';
  label: string;
  /** Includes the pairing key in the #fragment (never sent to servers). */
  url: string;
}

export interface RemoteInfo {
  enabled: boolean;
  port: number;
  urls: RemoteUrl[];
  clients: number;
  ntfyTopic: string;
  error?: string;
}

/** A project = one folder + its own crew. The active one is mirrored into the top-level settings. */
export interface ProjectInfo {
  id: string;
  name: string;
  cwd: string;
  crew: CrewMember[];
  advisorId: string | null;
  crewMode: CrewMode;
  failover: boolean;
  mission: MissionPrefs;
  lastUsed: number;
}

export type SecretField = 'apiKey' | 'openaiKey' | 'deepseekKey' | 'localToken' | 'remoteToken';

export interface PublicSettings extends Omit<AppSettings, SecretField> {
  hasApiKey: boolean;
  hasOpenaiKey: boolean;
  hasDeepseekKey: boolean;
  hasLocalToken: boolean;
  envApiKey: boolean;
}

export const MODELS: { id: string; label: string }[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
];

export const DEEPSEEK_MODELS = ['deepseek-v4-pro', 'deepseek-v4-flash'];

/** The model a provider will actually run with these settings. */
export function activeModel(s: Pick<AppSettings, 'provider' | 'model' | 'deepseekModel' | 'localModel' | 'openaiModel'>): string {
  if (s.provider === 'openai' || s.provider === 'chatgpt') return s.openaiModel;
  if (s.provider === 'deepseek') return s.deepseekModel;
  if (s.provider === 'local') return s.localModel;
  return s.model;
}

export function modelLabel(id: string): string {
  return MODELS.find((m) => m.id === id)?.label ?? id;
}

/** Whether the chosen provider has what it needs to run a task. */
export function providerReady(s: PublicSettings): { ok: boolean; reason?: string } {
  switch (s.provider) {
    case 'anthropic':
      return s.hasApiKey || s.envApiKey ? { ok: true } : { ok: false, reason: 'Add an Anthropic API key.' };
    case 'claude-plan':
    case 'chatgpt':
      return { ok: true };
    case 'openai':
      return s.hasOpenaiKey ? { ok: true } : { ok: false, reason: 'Add an OpenAI API key.' };
    case 'deepseek':
      if (!s.hasDeepseekKey) return { ok: false, reason: 'Add a DeepSeek API key.' };
      return s.deepseekModel ? { ok: true } : { ok: false, reason: 'Choose a DeepSeek model.' };
    case 'local':
      if (!s.localBaseUrl) return { ok: false, reason: 'Set the local server address.' };
      return s.localModel ? { ok: true } : { ok: false, reason: 'Choose a local model (try DETECT).' };
  }
}

export interface LocalModelsResult {
  ok: boolean;
  models: string[];
  error?: string;
}

/** Sign-in status reported by an agent engine (Claude Code or Codex). */
export interface ClaudeLoginStatus {
  signedIn: boolean;
  /** e.g. "Max plan · you@example.com" */
  detail: string;
}

export const ROOT_AGENT = 'root';

/** Bridge exposed by the preload script as `window.keyApi`. */
import type { PortRequest, PortResult, PortScan, SkillInfo } from './skills';

export interface KeyApi {
  getSettings(): Promise<PublicSettings>;
  saveSettings(patch: Partial<AppSettings>): Promise<PublicSettings>;
  chooseFolder(): Promise<string | null>;
  runTask(prompt: string): Promise<void>;
  stop(): Promise<void>;
  newSession(): Promise<void>;
  respondPermission(requestId: string, decision: PermissionDecision): Promise<void>;
  /** Ask a local server which models it has (OpenAI-style /v1/models, then Ollama /api/tags). */
  listLocalModels(baseUrl: string, token?: string): Promise<LocalModelsResult>;
  /** Ask the Claude Code engine whether it is signed in to a Claude plan. KEY never sees the credentials. */
  checkClaudeLogin(): Promise<ClaudeLoginStatus>;
  /** Ask the Codex engine whether it is signed in with ChatGPT. */
  checkChatgptLogin(): Promise<ClaudeLoginStatus>;
  /** Run Codex's own `codex login`, which opens OpenAI's sign-in page in the browser. */
  chatgptLogin(): Promise<ClaudeLoginStatus>;
  /** Re-read plan usage / balances for every crew member (emits a 'crew' event). */
  refreshUsage(): Promise<void>;
  /** Switch to another project (star system). Refused while a task runs. */
  selectProject(id: string): Promise<PublicSettings>;
  /** Add a project: asks for a folder when `cwd` is omitted. Copies the current crew. */
  addProject(cwd?: string): Promise<PublicSettings | null>;
  removeProject(id: string): Promise<PublicSettings>;
  /** Phone Link */
  getRemoteInfo(): Promise<RemoteInfo>;
  setRemote(enabled: boolean): Promise<RemoteInfo>;
  /** New pairing key: every paired phone must scan again. */
  resetRemoteKey(): Promise<RemoteInfo>;
  setNtfyTopic(topic: string): Promise<RemoteInfo>;
  testNtfy(): Promise<{ ok: boolean; error?: string }>;
  /** Mission branch controls */
  getMission(): Promise<MissionInfo | null>;
  applyMission(): Promise<{ ok: boolean; message: string }>;
  discardMission(): Promise<void>;
  rollbackMission(sha: string): Promise<void>;
  /** Make the project a git repository so checkpoints can work. */
  initGit(): Promise<{ ok: boolean; message: string }>;
  /** Replays of past missions in the current project. */
  listReplays(): Promise<ReplaySummary[]>;
  loadReplay(id: string): Promise<{ summary: ReplaySummary; frames: ReplayFrame[] } | null>;
  /** Resolve an instruction-file conflict by choosing the file to keep. */
  syncInstructionsNow(prefer?: string): Promise<{ action: 'none' | 'synced' | 'conflict'; message: string; files?: string[] }>;
  /** Track record per kind of task, for one crew member. */
  /** Everything the current mission changed (null when there is no live mission). */
  missionDiff(): Promise<{ diff: string; stat: string; files: string[] } | null>;
  /** What one checkpoint changed. */
  checkpointDiff(sha: string): Promise<{ diff: string; stat: string; files: string[] } | null>;
  memberStats(provider: string, model: string): Promise<Record<string, { runs: number; ok: number; fail: number; rejected: number }>>;
  /** Skills: KEY's library plus other tools' skills, for the current project. */
  listSkills(): Promise<SkillInfo[]>;
  /** The SKILL.md of a library skill (null when it's gone). */
  readSkill(name: string): Promise<string | null>;
  /** Create a skill (no `previous`) or edit one; `raw` saves a whole SKILL.md. */
  saveSkill(p: { name: string; description?: string; body?: string; raw?: string; previous?: string }): Promise<{ ok: boolean; error?: string; skill?: SkillInfo }>;
  deleteSkill(name: string): Promise<void>;
  setSkillEnabled(name: string, enabled: boolean): Promise<PublicSettings>;
  /** Pick a skill folder (or a folder of skills) and copy it into the library. */
  importSkills(kind: 'folder' | 'file'): Promise<{ imported: string[]; errors: string[] } | null>;
  /** Copy another tool's skill into KEY's library. */
  copySkillToLibrary(dir: string): Promise<{ ok: boolean; error?: string }>;
  showSkill(dir: string): Promise<void>;
  /** Projects (and skills) from Claude Code, Codex, Cursor, VS Code… on this computer. */
  scanForeignProjects(): Promise<PortScan>;
  portProjects(req: PortRequest): Promise<PortResult>;
  onEvent(cb: (e: HudEvent) => void): () => void;
  /** The OS accent colour as #rrggbb, or null where the platform has none. */
  accentColor(): Promise<string | null>;
  /** Application-menu commands ('new-task', 'run', 'apply', …). */
  onMenu(cb: (command: string) => void): () => void;
  platform: string;
}

// ---------- tool classification (shared by backend + demo) ----------

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Make `p` relative to `cwd` when it is inside it. */
export function relPath(p: string, cwd: string): string {
  const np = normPath(p);
  const nc = normPath(cwd);
  if (!np) return '.';
  if (np === nc) return '.';
  if (nc && np.toLowerCase().startsWith(nc.toLowerCase() + '/')) return np.slice(nc.length + 1);
  if (!np.startsWith('/') && !/^[a-zA-Z]:\//.test(np)) return np; // already relative
  const parts = np.split('/').filter(Boolean);
  return '~ext/' + parts.slice(-2).join('/');
}

function basename(p: string): string {
  const parts = normPath(p).split('/');
  return parts[parts.length - 1] || p;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url.slice(0, 40);
  }
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

const READ_CMDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'wc', 'nl', 'sed', 'awk', 'jq', 'file', 'stat']);
const LIST_CMDS = new Set(['ls', 'find', 'tree', 'fd', 'du']);
const GREP_CMDS = new Set(['grep', 'rg', 'ag', 'egrep', 'fgrep', 'git-grep']);

function looksPathy(t: string): boolean {
  return !!t && !t.startsWith('-') && !/[*?{}$`'"=]/.test(t) && (/[\\/]/.test(t) || /\.[A-Za-z0-9]{1,8}$/.test(t) || t === '.');
}

/**
 * Agents often read and search with plain shell commands (cat, ls, grep...).
 * Map the simple, single-purpose ones onto the file graph so the map stays
 * truthful; anything else stays a shell command node.
 */
export function classifyShell(cmd: string, cwd: string): { op: ToolOp; target: ToolTarget } | null {
  // A simple redirect into a file is a write: `printf ... > notes.txt`
  const redirect = cmd.match(/(?:^|[^>2&])>{1,2}\s*([^\s;&|<>]+)\s*(?:$|&&|;)/);
  if (redirect && looksPathy(redirect[1]) && !redirect[1].startsWith('/dev/')) {
    const rel = relPath(redirect[1], cwd);
    return { op: 'write', target: { kind: 'file', key: rel, label: basename(rel), detail: cmd } };
  }
  const first = cmd.split(/&&|\|\||;|\|/)[0].trim();
  const tokens = first.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  if (tokens[0] === 'cd' || tokens[0] === 'sudo' || tokens[0] === 'env') return null;
  let prog = tokens[0] ?? '';
  let args = tokens.slice(1);
  if (prog === 'git' && args[0] === 'grep') {
    prog = 'git-grep';
    args = args.slice(1);
  }
  if (prog === 'sed' && !args.includes('-n')) return null; // sed without -n usually edits
  const paths = args.filter(looksPathy);
  const clean = (t: string) => !!t && !t.startsWith('-') && !/[*?{}$`'"=()<>]/.test(t);
  const plainArgs = args.filter(clean);
  if (READ_CMDS.has(prog) && paths.length) {
    const rel = relPath(paths[paths.length - 1], cwd);
    return { op: 'read', target: { kind: 'file', key: rel, label: basename(rel), detail: cmd } };
  }
  if (LIST_CMDS.has(prog)) {
    const rel = plainArgs.length ? relPath(plainArgs[0], cwd) : '.';
    const isFile = /\.[A-Za-z0-9]{1,8}$/.test(rel) && rel !== '.';
    if (isFile) return { op: 'read', target: { kind: 'file', key: rel, label: basename(rel), detail: cmd } };
    return { op: 'search', target: { kind: 'dir', key: rel, label: rel === '.' ? 'project' : basename(rel), detail: cmd } };
  }
  if (GREP_CMDS.has(prog)) {
    // grep PATTERN [PATH...]: the last argument is a path when there are two or more
    const lastArg = args[args.length - 1] ?? '';
    const positional = args.filter((t) => !t.startsWith('-'));
    const last = clean(lastArg) && (positional.length >= 2 || looksPathy(lastArg)) ? lastArg : '';
    const rel = last ? relPath(last, cwd) : '.';
    if (/\.[A-Za-z0-9]{1,8}$/.test(rel) && rel !== '.') return { op: 'search', target: { kind: 'file', key: rel, label: basename(rel), detail: cmd } };
    return { op: 'search', target: { kind: 'dir', key: rel, label: rel === '.' ? 'project' : basename(rel), detail: cmd } };
  }
  return null;
}

/** Codex reports commands wrapped in a login shell (`/bin/bash -lc '…'`); show the real command. */
/** Codex reports some recoverable conditions as errors; these are just status notices. */
export function isCodexNotice(message: string): boolean {
  return /^(reconnecting|falling back|model metadata|retrying)/i.test(message.trim());
}

export function unwrapShell(cmd: string): string {
  const m = cmd.trim().match(/^(?:\S*[\\/])?(?:bash|zsh|sh)(?:\.exe)?\s+-l?c\s+(['"])([\s\S]*)\1$/);
  return m ? m[2] : cmd;
}

export function classifyTool(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
): { op: ToolOp; target: ToolTarget } {
  const filePath = str(input.file_path) || str(input.notebook_path);
  switch (name) {
    case 'Read': {
      const rel = relPath(filePath, cwd);
      return { op: 'read', target: { kind: 'file', key: rel, label: basename(rel), detail: filePath } };
    }
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const rel = relPath(filePath, cwd);
      return { op: 'write', target: { kind: 'file', key: rel, label: basename(rel), detail: filePath } };
    }
    case 'Glob':
    case 'Grep':
    case 'LS': {
      const p = str(input.path);
      const rel = p ? relPath(p, cwd) : '.';
      const pattern = str(input.pattern);
      return {
        op: 'search',
        target: { kind: 'dir', key: rel, label: rel === '.' ? 'project' : basename(rel), detail: pattern ? `${name} ${pattern}` : name },
      };
    }
    case 'Bash':
    case 'PowerShell':
    case 'BashOutput': {
      const cmd = str(input.command) || str(input.bash_id) || name;
      const fs = name === 'Bash' ? classifyShell(cmd, cwd) : null;
      if (fs) return fs;
      return { op: 'exec', target: { kind: 'command', key: 'cmd:' + clip(cmd, 60), label: clip(cmd, 28), detail: cmd } };
    }
    case 'WebFetch': {
      const url = str(input.url);
      return { op: 'fetch', target: { kind: 'web', key: 'web:' + hostOf(url), label: hostOf(url), detail: url } };
    }
    case 'WebSearch': {
      const q = str(input.query);
      return { op: 'fetch', target: { kind: 'web', key: 'web:search', label: 'web search', detail: q } };
    }
    case 'Task':
    case 'Agent': {
      const d = str(input.description) || str(input.subagent_type) || 'subagent';
      return { op: 'spawn', target: { kind: 'agent', key: 'agent', label: clip(d, 28), detail: str(input.prompt) } };
    }
    case 'TodoWrite':
      return { op: 'plan', target: { kind: 'other', key: 'plan', label: 'plan', detail: 'Updated task list' } };
    default:
      if (name.startsWith('mcp__key_crew__')) {
        // KEY's own crew tools: the delegation itself is drawn as a satellite core.
        return { op: 'plan', target: { kind: 'other', key: 'plan', label: name.slice('mcp__key_crew__'.length), detail: clip(JSON.stringify(input), 200) } };
      }
      if (name.startsWith('mcp__')) {
        const [, server = 'mcp', tool = ''] = name.split('__');
        return { op: 'other', target: { kind: 'mcp', key: 'mcp:' + server, label: server, detail: tool } };
      }
      return { op: 'other', target: { kind: 'other', key: 'tool:' + name, label: name, detail: clip(JSON.stringify(input), 200) } };
  }
}
