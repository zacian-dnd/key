import { activeModel, DEEPSEEK_BASE_URL, type AppSettings, type ClaudeLoginStatus } from '../shared/events.ts';

// Everything that decides where the engine sends requests and how it
// authenticates. We clear these and set exactly what the chosen provider needs,
// so a stray variable in the user's shell can't silently redirect a task.
const ROUTING_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
];

export function normalizeBaseUrl(url: string): string {
  // The engine appends /v1/messages itself.
  return url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

// Claude/Anthropic variables a user may deliberately set for the engine. Every
// other inherited CLAUDE_* / ANTHROPIC_* variable is dropped: if KEY is started
// from inside another Claude Code session (or a cloud sandbox), those would make
// the engine act as part of *that* session and send its credentials along —
// even to a local server or DeepSeek.
const KEEP_VARS = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_USE_POWERSHELL_TOOL', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS']);

/**
 * The environment for the Claude engine process: the parent environment minus
 * anything that routes or authenticates requests, plus exactly what the chosen
 * provider needs. Pure, so it can be unit-tested.
 */
export function buildEngineEnv(
  s: AppSettings,
  parent: Record<string, string | undefined>,
  clientApp: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...parent };
  const inheritedKey = parent.ANTHROPIC_API_KEY;
  const inheritedOauth = parent.CLAUDE_CODE_OAUTH_TOKEN;
  for (const k of Object.keys(env)) {
    if ((/^(CLAUDE|ANTHROPIC_|CCR_)/.test(k) || k === 'CLAUDECODE') && !KEEP_VARS.has(k)) delete env[k];
  }
  for (const v of ROUTING_VARS) delete env[v];
  env.CLAUDE_AGENT_SDK_CLIENT_APP = clientApp;
  const model = activeModel(s);

  switch (s.provider) {
    case 'anthropic':
      env.ANTHROPIC_API_KEY = s.apiKey || inheritedKey;
      // An OAuth token in the environment would otherwise win over the key.
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      break;
    case 'claude-plan':
      // Nothing to set: with no API key, the Claude Code engine uses the sign-in
      // the user completed themselves through Claude Code's own /login flow (or a
      // CLAUDE_CODE_OAUTH_TOKEN they exported). KEY never reads or stores it.
      if (inheritedOauth) env.CLAUDE_CODE_OAUTH_TOKEN = inheritedOauth;
      break;
    case 'deepseek':
      env.ANTHROPIC_BASE_URL = DEEPSEEK_BASE_URL;
      env.ANTHROPIC_AUTH_TOKEN = s.deepseekKey;
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
      env.CLAUDE_CODE_SUBAGENT_MODEL = model;
      // Background "haiku" calls are left as claude-haiku-*, which DeepSeek maps to its fast model.
      env.API_TIMEOUT_MS = '600000';
      env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      break;
    case 'local':
      env.ANTHROPIC_BASE_URL = normalizeBaseUrl(s.localBaseUrl);
      env.ANTHROPIC_AUTH_TOKEN = s.localToken || 'local';
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_SMALL_FAST_MODEL = model;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
      env.ANTHROPIC_DEFAULT_HAIKU_MODEL = model;
      env.CLAUDE_CODE_SUBAGENT_MODEL = model;
      env.API_TIMEOUT_MS = '1800000'; // local models can be slow
      env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
      env.CLAUDE_CODE_ATTRIBUTION_HEADER = '0'; // keeps local prompt caches warm
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      break;
  }
  return env;
}

/**
 * Turn the engine's account info into a sign-in status. With no plan sign-in the
 * engine still reports a type ("Claude API"), so only real plan names count.
 */
export function describeLogin(info: { subscriptionType?: string; email?: string; apiKeySource?: string }): ClaudeLoginStatus {
  const raw = (info.subscriptionType ?? '').trim();
  const plan = raw.replace(/^claude\s+/i, '').replace(/\s+plan$/i, '');
  const isPlan = /^(pro|max|ultra|team|enterprise)\b/i.test(plan) && !info.apiKeySource;
  if (!isPlan) return { signedIn: false, detail: 'Not signed in to a Claude plan yet — run `claude`, then /login.' };
  const name = plan[0].toUpperCase() + plan.slice(1);
  return { signedIn: true, detail: [`${name} plan`, info.email].filter(Boolean).join(' · ') };
}

/** Tools that only work against Anthropic's own API. */
export function unsupportedTools(s: Pick<AppSettings, 'provider'>): string[] {
  return s.provider === 'deepseek' || s.provider === 'local' ? ['WebSearch'] : [];
}

// ---------------------------------------------------------------- OpenAI Codex engine

export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';

/**
 * Environment for the Codex engine: inherited env minus any OpenAI/Codex routing
 * or credentials (and any Claude/Anthropic ones). The API key, when used, is
 * passed per run through the SDK, never left in the environment.
 */
export function buildCodexEnv(parent: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) {
    if (v === undefined) continue;
    if (/^(OPENAI_|CODEX_|CLAUDE|ANTHROPIC_|CCR_)/.test(k) && k !== 'CODEX_HOME') continue;
    env[k] = v;
  }
  return env;
}

/**
 * Codex can't pause mid-task to ask for approval through its SDK, so KEY's
 * autonomy levels map onto Codex's OS-level sandbox instead.
 */
export function codexSafety(mode: AppSettings['permissionMode']): { sandboxMode: CodexSandbox; networkAccessEnabled: boolean } {
  switch (mode) {
    case 'plan':
      return { sandboxMode: 'read-only', networkAccessEnabled: false };
    case 'bypassPermissions':
      return { sandboxMode: 'danger-full-access', networkAccessEnabled: true };
    default:
      return { sandboxMode: 'workspace-write', networkAccessEnabled: false };
  }
}

/** Pin how Codex authenticates so a ChatGPT run can't silently fall back to API billing, or vice versa. */
export function codexLoginMethod(provider: AppSettings['provider']): 'chatgpt' | 'api' {
  return provider === 'chatgpt' ? 'chatgpt' : 'api';
}

/** Interpret `codex login status` output. */
export function describeCodexLogin(output: string, exitCode: number | null): ClaudeLoginStatus {
  const text = output.replace(/WARNING:[^\n]*\n?/g, '').trim();
  if (exitCode === 0 && /chatgpt/i.test(text)) return { signedIn: true, detail: 'Signed in with ChatGPT' };
  if (exitCode === 0 && /api key/i.test(text))
    return { signedIn: false, detail: 'Codex is set up with an API key, not ChatGPT. Click SIGN IN WITH CHATGPT.' };
  return { signedIn: false, detail: 'Not signed in with ChatGPT yet.' };
}

// ---------------------------------------------------------------- DeepSeek live spend

export interface Balance {
  currency: string;
  total: number;
}

/** Parse DeepSeek's GET /user/balance response (amounts may be numbers or decimal strings). */
export function parseDeepseekBalance(json: unknown): Balance | null {
  const infos = (json as { balance_infos?: { currency?: string; total_balance?: string | number }[] })?.balance_infos;
  if (!Array.isArray(infos) || !infos.length) return null;
  const all = infos
    .map((b) => ({ currency: String(b.currency ?? ''), total: Number(b.total_balance) }))
    .filter((b) => b.currency && Number.isFinite(b.total));
  if (!all.length) return null;
  return all.find((b) => b.currency === 'USD' && b.total > 0) ?? all.find((b) => b.total > 0) ?? all[0];
}

/** Money spent between two balance readings, rounded to a hundredth of a cent. */
export function spentBetween(start: Balance, now: Balance): number {
  if (start.currency !== now.currency) return 0;
  return Math.max(0, Math.round((start.total - now.total) * 10000) / 10000);
}

// ---------------------------------------------------------------- plan usage parsing

import type { MemberUsage } from '../shared/crew.ts';

type Window = { utilization?: number | null; resets_at?: string | null } | null | undefined;

const WINDOW_LABEL: Record<string, string> = {
  five_hour: '5h',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
  seven_day_oauth_apps: 'weekly apps',
};

/** Claude plan usage from the engine's /usage data: report the most-used window. */
export function parseClaudeUsage(resp: { rate_limits_available?: boolean; rate_limits?: object | null } | null | undefined): MemberUsage {
  if (!resp?.rate_limits_available || !resp.rate_limits) return { note: 'plan usage unavailable (not signed in to a plan?)' };
  let worst: { used: number; label: string; resets?: number } | null = null;
  for (const [k, w] of Object.entries(resp.rate_limits) as [string, Window][]) {
    if (!w || Array.isArray(w) || typeof w.utilization !== 'number' || !(k in WINDOW_LABEL)) continue;
    if (!worst || w.utilization > worst.used) {
      const r = w.resets_at ? Date.parse(w.resets_at) : NaN;
      worst = { used: w.utilization, label: WINDOW_LABEL[k], resets: Number.isFinite(r) ? r : undefined };
    }
  }
  if (!worst) return { note: 'no plan limits reported' };
  const leftPct = Math.max(0, Math.min(100, 100 - worst.used));
  return { leftPct, window: worst.label, resetsAt: worst.resets, ...(leftPct <= 0 ? { exhausted: true, until: worst.resets, note: 'usage limit reached' } : {}) };
}

/** Claude rate-limit events: utilization may be a 0–1 fraction; resetsAt is in seconds. */
export function parseClaudeRateLimit(info: { status?: string; utilization?: number; resetsAt?: number; rateLimitType?: string }): MemberUsage {
  const out: MemberUsage = {};
  const ts = (n?: number) => (n === undefined ? undefined : n < 1e12 ? n * 1000 : n);
  if (typeof info.utilization === 'number') {
    const used = info.utilization <= 1 ? info.utilization * 100 : info.utilization;
    out.leftPct = Math.max(0, Math.min(100, 100 - used));
    out.window = WINDOW_LABEL[info.rateLimitType ?? ''] ?? info.rateLimitType;
    out.resetsAt = ts(info.resetsAt);
  }
  if (info.status === 'rejected') Object.assign(out, { exhausted: true, until: ts(info.resetsAt), note: 'usage limit reached', leftPct: 0 });
  return out;
}

type CodexWindow = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null;

/** ChatGPT plan usage from Codex's account/rateLimits/read. */
export function parseCodexRateLimits(r: {
  ordinaryUsageAllowed?: boolean | null;
  rateLimits?: { primary: CodexWindow; secondary: CodexWindow; rateLimitReachedType?: string | null } | null;
} | null): MemberUsage {
  const rl = r?.rateLimits;
  if (!rl) return { note: 'plan usage unavailable' };
  const label = (w: NonNullable<CodexWindow>) =>
    w.windowDurationMins === 300 ? '5h' : w.windowDurationMins === 10080 ? 'weekly' : w.windowDurationMins ? `${Math.round(w.windowDurationMins / 60)}h` : '';
  const wins = [rl.primary, rl.secondary].filter((w): w is NonNullable<CodexWindow> => Boolean(w));
  if (!wins.length) return { note: 'no plan limits reported' };
  const worst = wins.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const resetsAt = worst.resetsAt ? (worst.resetsAt < 1e12 ? worst.resetsAt * 1000 : worst.resetsAt) : undefined;
  const leftPct = Math.max(0, Math.min(100, 100 - worst.usedPercent));
  const blocked = r?.ordinaryUsageAllowed === false || Boolean(rl.rateLimitReachedType) || leftPct <= 0;
  return { leftPct, window: label(worst), resetsAt, ...(blocked ? { exhausted: true, until: resetsAt, note: 'usage limit reached' } : {}) };
}
