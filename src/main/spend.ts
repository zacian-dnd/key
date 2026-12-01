import type { HudEvent } from '../shared/events.ts';
import { parseDeepseekBalance, spentBetween, type Balance } from './env.ts';

// ---------------------------------------------------------------- DeepSeek live spend

export async function fetchDeepseekBalance(key: string, base = 'https://api.deepseek.com'): Promise<Balance | null> {
  const r = await fetch(`${base}/user/balance`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`DeepSeek balance check failed (HTTP ${r.status})`);
  return parseDeepseekBalance(await r.json());
}

/**
 * Measures real DeepSeek spend by watching the account balance: a reading when
 * the session starts, then fresh readings while tasks run. No price tables.
 */
export class SpendMeter {
  private baseline: Balance | null = null;
  private key = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private warned = false;

  private emit: (e: HudEvent) => void;
  private fetchBalance: (key: string) => Promise<Balance | null>;

  constructor(emit: (e: HudEvent) => void, fetchBalance: (key: string) => Promise<Balance | null> = (k) => fetchDeepseekBalance(k)) {
    this.emit = emit;
    this.fetchBalance = fetchBalance;
  }

  reset(): void {
    this.stop();
    this.baseline = null;
  }

  private async read(): Promise<Balance | null> {
    try {
      return await this.fetchBalance(this.key);
    } catch (e) {
      if (!this.warned) {
        this.warned = true;
        this.emit({ kind: 'error', message: `Live DeepSeek cost unavailable: ${e instanceof Error ? e.message : String(e)}` });
      }
      return null;
    }
  }

  async poll(): Promise<void> {
    if (!this.baseline) return;
    const now = await this.read();
    if (now) this.emit({ kind: 'spend', amount: spentBetween(this.baseline, now), currency: now.currency, balance: now.total });
  }

  /** Call before a task starts. */
  async begin(key: string, intervalMs = 6000): Promise<void> {
    if (key !== this.key) {
      this.reset();
      this.key = key;
      this.warned = false;
    }
    if (!this.baseline) {
      this.baseline = await this.read();
      if (this.baseline) this.emit({ kind: 'spend', amount: 0, currency: this.baseline.currency, balance: this.baseline.total });
    }
    this.stop();
    if (this.baseline) this.timer = setInterval(() => void this.poll(), intervalMs);
  }

  /** Call when a task ends: DeepSeek's balance can lag, so re-read a few times. */
  end(delays = [0, 4000, 12000, 30000]): void {
    this.stop();
    for (const d of delays) setTimeout(() => void this.poll(), d);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
