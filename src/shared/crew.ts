// Crew: several AI models working together. One can be the ADVISOR, which
// delegates work to the others; the list order is also the failover order.

import {
  activeModel,
  engineFor,
  modelLabel,
  PROVIDERS,
  providerReady,
  type AppSettings,
  type ProviderId,
  type PublicSettings,
} from './events.ts';

export interface CrewMember {
  id: string;
  provider: ProviderId;
  /** '' = the provider's model from its connection settings (or Codex's default). */
  model: string;
  /** What this member is good at / why you'd pick it. Shown to the advisor. */
  skills: string;
  enabled: boolean;
}

export type CrewMode = 'single' | 'advisor' | 'routed';

/** Live availability of one member, as shown in the CREW panel and given to the advisor. */
export interface MemberUsage {
  /** % of the plan window still available (0-100), for subscription plans. */
  leftPct?: number;
  /** Which window that % is for, e.g. "5h" or "weekly". */
  window?: string;
  /** When the most constrained window resets (ms since epoch). */
  resetsAt?: number;
  /** Money left in the account (DeepSeek). */
  balance?: number;
  /** Money spent this KEY session (DeepSeek, measured). */
  spent?: number;
  currency?: string;
  /** Out of usage / unreachable: skip it until `until` (ms since epoch) or until the user retries. */
  exhausted?: boolean;
  until?: number;
  /** Short human note, e.g. "usage limit reached" or "not signed in". */
  note?: string;
}

export interface CrewStatus {
  member: CrewMember;
  name: string;
  ready: boolean;
  usage: MemberUsage;
  role: 'advisor' | 'member';
  state: 'idle' | 'working' | 'exhausted' | 'offline';
}

export function newMemberId(): string {
  return 'm_' + Math.random().toString(36).slice(2, 8);
}

/** Settings as seen by one member: same folder/autonomy/keys, its own provider and model. */
export function memberSettings(s: AppSettings, m: CrewMember): AppSettings {
  const out: AppSettings = { ...s, provider: m.provider };
  if (m.model) {
    if (m.provider === 'openai' || m.provider === 'chatgpt') out.openaiModel = m.model;
    else if (m.provider === 'deepseek') out.deepseekModel = m.model;
    else if (m.provider === 'local') out.localModel = m.model;
    else out.model = m.model;
  }
  return out;
}

export function memberModel(s: Pick<AppSettings, 'model' | 'openaiModel' | 'deepseekModel' | 'localModel'>, m: CrewMember): string {
  return activeModel({ ...s, ...memberSettings(s as AppSettings, m), provider: m.provider }) || (engineFor(m.provider) === 'codex' ? 'Codex default' : '');
}

export function memberName(s: Pick<AppSettings, 'model' | 'openaiModel' | 'deepseekModel' | 'localModel'>, m: CrewMember): string {
  const p = PROVIDERS.find((x) => x.id === m.provider);
  const model = modelLabel(memberModel(s, m)) || 'default model';
  const via = { anthropic: 'API', 'claude-plan': 'Claude plan', openai: 'OpenAI API', chatgpt: 'ChatGPT plan', deepseek: 'DeepSeek', local: 'local' }[m.provider] ?? p?.short;
  return `${model} · ${via}`;
}

export function memberReady(s: PublicSettings, m: CrewMember): boolean {
  if (!m.enabled) return false;
  const ms = { ...s, provider: m.provider } as PublicSettings;
  if (m.model) {
    if (m.provider === 'deepseek') ms.deepseekModel = m.model;
    if (m.provider === 'local') ms.localModel = m.model;
  }
  return providerReady(ms).ok;
}

export function isAvailable(u: MemberUsage | undefined, now = Date.now()): boolean {
  if (!u?.exhausted) return true;
  return u.until !== undefined && u.until <= now;
}

/**
 * The member that should run next: the preferred one if it's usable, otherwise
 * the first usable member in crew order (the failover chain). `skip` excludes
 * members that already failed during this task.
 */
export function pickMember(
  crew: CrewMember[],
  usable: (m: CrewMember) => boolean,
  opts: { preferId?: string | null; skip?: Set<string> } = {},
): CrewMember | null {
  const ok = (m: CrewMember) => m.enabled && !opts.skip?.has(m.id) && usable(m);
  const pref = opts.preferId ? crew.find((m) => m.id === opts.preferId) : undefined;
  if (pref && ok(pref)) return pref;
  return crew.find(ok) ?? null;
}

export type FailureKind = 'exhausted' | 'unavailable' | 'other';

/** Decide whether a failure means "this model can't serve right now" (→ fail over) or is a normal task error. */
export function classifyFailure(message: string, errorCode?: string): FailureKind {
  const m = message.toLowerCase();
  if (errorCode === 'billing_error' || errorCode === 'rate_limit' || errorCode === 'account_on_hold') return 'exhausted';
  if (errorCode === 'authentication_failed' || errorCode === 'oauth_org_not_allowed' || errorCode === 'model_not_found') return 'unavailable';
  if (
    /usage limit|rate.?limit|limit reached|hit your limit|quota|insufficient_quota|insufficient balance|credit balance is too low|out of credits|exceeded your current|too many requests|\b429\b|\b402\b|payment required|billing/.test(
      m,
    )
  )
    return 'exhausted';
  if (
    /not logged in|please run \/login|authentication|unauthori[sz]ed|\b401\b|\b403\b|invalid api key|incorrect api key|sign in|can't reach|cannot reach|econnrefused|enotfound|fetch failed|network error|connection error|no connection/.test(
      m,
    )
  )
    return 'unavailable';
  return 'other';
}

function money(n: number, currency = 'USD'): string {
  const sym = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency + ' ';
  return sym + (n > 0 && n < 0.1 ? n.toFixed(3) : n.toFixed(2));
}

function until(ts: number, now = Date.now()): string {
  const mins = Math.max(0, Math.round((ts - now) / 60000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h}h${mins % 60 ? ` ${mins % 60}m` : ''}` : `${Math.round(h / 24)}d`;
}

/** One-line usage summary, e.g. "62% left (5h) · resets 2h 10m" or "$4.21 left · $0.03 spent". */
export function usageText(provider: ProviderId, u: MemberUsage, now = Date.now()): string {
  if (u.exhausted && !isAvailable(u, now)) return `OUT${u.until ? ` · back in ${until(u.until, now)}` : ''}${u.note ? ` · ${u.note}` : ''}`;
  if (u.leftPct !== undefined) return `${Math.round(u.leftPct)}% left${u.window ? ` (${u.window})` : ''}${u.resetsAt ? ` · resets ${until(u.resetsAt, now)}` : ''}`;
  if (u.balance !== undefined) return `${money(u.balance, u.currency)} left${u.spent ? ` · ${money(u.spent, u.currency)} spent` : ''}`;
  if (provider === 'local') return 'unlimited · local';
  if (provider === 'anthropic' || provider === 'openai') return 'pay-as-you-go API';
  return u.note ?? 'usage unknown';
}

/** A starting description for a new member; the user can edit it. */
export function defaultSkills(provider: ProviderId, model = ''): string {
  const m = model.toLowerCase();
  if (/haiku|flash|mini|nano/.test(m)) return 'Fast and cheap: simple edits, scripts, boilerplate, bulk work.';
  if (/opus|fable|mythos|pro\b|gpt-5(?!.*mini)/.test(m)) return 'Strongest reasoning: planning, architecture, hard bugs, reviews.';
  switch (provider) {
    case 'claude-plan':
    case 'anthropic':
      return 'Strong all-round coder and planner.';
    case 'chatgpt':
    case 'openai':
      return 'Strong coder; good second opinion.';
    case 'deepseek':
      return 'Very low cost per token: bulk coding, refactors, tests.';
    case 'local':
      return 'Free and private: small, well-defined tasks.';
  }
}

/** Keep only well-formed members (used when loading or saving settings). */
export function sanitizeCrew(raw: unknown, providers: readonly string[]): CrewMember[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CrewMember[] = [];
  for (const r of raw as Partial<CrewMember>[]) {
    if (!r || typeof r !== 'object' || !providers.includes(r.provider as string)) continue;
    let id = typeof r.id === 'string' && /^[\w-]{1,40}$/.test(r.id) ? r.id : newMemberId();
    while (seen.has(id)) id = newMemberId();
    seen.add(id);
    out.push({
      id,
      provider: r.provider as ProviderId,
      model: typeof r.model === 'string' ? r.model.trim().slice(0, 120) : '',
      skills: typeof r.skills === 'string' ? r.skills.trim().slice(0, 400) : '',
      enabled: r.enabled !== false,
    });
  }
  return out.slice(0, 16);
}
