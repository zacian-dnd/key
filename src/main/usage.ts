import os from 'node:os';
import { query, type SDKRateLimitInfo, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { isAvailable, type MemberUsage } from '../shared/crew';
import type { AppSettings, HudEvent, ProviderId } from '../shared/events';
import { parseClaudeRateLimit, parseClaudeUsage, parseCodexRateLimits } from './env';
import { buildEnv, resolveClaudeBinary } from './providers';
import { readChatgptRateLimits } from './codex';
import { SpendMeter } from './spend';

/** Ask the Claude engine for the plan's usage windows. No model request is sent. */
async function probeClaudePlan(s: AppSettings): Promise<MemberUsage> {
  let release: () => void = () => {};
  const hold = new Promise<void>((r) => (release = r));
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await hold;
  }
  const q = query({
    prompt: idle(),
    options: {
      env: buildEnv({ ...s, provider: 'claude-plan' }),
      cwd: os.homedir(),
      settingSources: [],
      persistSession: false,
      pathToClaudeCodeExecutable: resolveClaudeBinary(),
    },
  });
  try {
    const resp = await Promise.race([
      // Experimental in the SDK; any failure just means "usage unknown".
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000)),
    ]);
    return parseClaudeUsage(resp);
  } catch {
    return { note: 'plan usage unavailable' };
  } finally {
    release();
    q.close();
  }
}

async function probeChatgptPlan(): Promise<MemberUsage> {
  const r = await readChatgptRateLimits();
  if (r.error) return { note: /auth/i.test(r.error) ? 'not signed in with ChatGPT' : 'plan usage unavailable' };
  return parseCodexRateLimits(r.result as Parameters<typeof parseCodexRateLimits>[0]);
}

/**
 * Usage left per provider account (a plan or a key is shared by every crew
 * member that uses it), plus "out of usage" marks used for failover.
 */
export class UsageTracker {
  private usage = new Map<ProviderId, MemberUsage>();
  private meter: SpendMeter;
  private refreshing: Promise<void> | null = null;
  onChange: () => void = () => {};

  constructor(private send: (e: HudEvent) => void) {
    this.meter = new SpendMeter((e) => {
      if (e.kind === 'spend') this.merge('deepseek', { balance: e.balance, spent: e.amount, currency: e.currency });
      if (e.kind === 'spend' && e.balance !== undefined && e.balance <= 0) this.markOut('deepseek', 'exhausted', 'balance is empty');
      this.send(e);
    });
  }

  get(p: ProviderId): MemberUsage {
    return this.usage.get(p) ?? {};
  }

  available(p: ProviderId): boolean {
    return isAvailable(this.usage.get(p));
  }

  private merge(p: ProviderId, u: MemberUsage): void {
    const cur = this.usage.get(p) ?? {};
    // A fresh reading that isn't exhausted clears an old exhaustion mark.
    const next = { ...cur, ...u };
    if (!u.exhausted && u.leftPct !== undefined && u.leftPct > 0) {
      delete next.exhausted;
      delete next.until;
      if (next.note === 'usage limit reached') delete next.note;
    }
    this.usage.set(p, next);
    this.onChange();
  }

  markOut(p: ProviderId, kind: 'exhausted' | 'unavailable', reason: string): void {
    const cur = this.usage.get(p) ?? {};
    // Unreachable/unauthorised providers get another chance after 10 minutes.
    const until = cur.until ?? (kind === 'unavailable' ? Date.now() + 10 * 60_000 : cur.resetsAt);
    this.usage.set(p, { ...cur, exhausted: true, until, note: kind === 'unavailable' ? 'unreachable' : 'out of usage' });
    void reason;
    this.onChange();
  }

  markOk(p: ProviderId): void {
    const cur = this.usage.get(p);
    if (cur?.exhausted) {
      const { exhausted: _e, until: _u, note: _n, ...rest } = cur;
      this.usage.set(p, rest);
      this.onChange();
    }
  }

  /** Forget exhaustion marks (user asked to retry). */
  resetMarks(): void {
    for (const [p, u] of this.usage) if (u.exhausted) this.usage.set(p, { ...u, exhausted: false, until: undefined });
    this.onChange();
  }

  onRateLimit(p: ProviderId, info: SDKRateLimitInfo): void {
    this.merge(p, parseClaudeRateLimit(info));
  }

  async beforeRun(p: ProviderId, s: AppSettings): Promise<void> {
    if (p === 'deepseek') await this.meter.begin(s.deepseekKey);
  }

  afterRun(p: ProviderId, s: AppSettings): void {
    if (p === 'deepseek') this.meter.end();
    if (p === 'claude-plan' || p === 'chatgpt') setTimeout(() => void this.refresh(s, [p]), 3000);
  }

  newSession(): void {
    this.meter.reset();
  }

  /** Re-read plan usage for the providers the crew uses. */
  refresh(s: AppSettings, only?: ProviderId[]): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const providers = new Set((only ?? s.crew.filter((m) => m.enabled).map((m) => m.provider)) as ProviderId[]);
    this.refreshing = (async () => {
      const jobs: Promise<void>[] = [];
      if (providers.has('claude-plan')) jobs.push(probeClaudePlan(s).then((u) => this.merge('claude-plan', u)));
      if (providers.has('chatgpt')) jobs.push(probeChatgptPlan().then((u) => this.merge('chatgpt', u)));
      if (providers.has('deepseek') && s.deepseekKey) jobs.push(this.meter.begin(s.deepseekKey, 3_600_000).then(() => this.meter.stop()));
      await Promise.allSettled(jobs);
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }
}
