// Learn from results: which model did well or badly at which kind of task.
import fs from 'node:fs';
import path from 'node:path';
import type { Category, TrackRecord } from '../shared/router.ts';

export type Outcome = 'ok' | 'fail' | 'rejected';

type Table = Record<string, Partial<Record<Category, TrackRecord>>>;

/** Track records keyed by "provider|model", persisted as JSON. */
export class StatsStore {
  private table: Table = {};
  private file: string;

  constructor(file: string) {
    this.file = file;
    try {
      this.table = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.table = {};
    }
  }

  static key(provider: string, model: string): string {
    return `${provider}|${model || 'default'}`;
  }

  get(key: string, c: Category): TrackRecord | undefined {
    return this.table[key]?.[c];
  }

  all(key: string): Partial<Record<Category, TrackRecord>> {
    return this.table[key] ?? {};
  }

  record(key: string, c: Category, outcome: Outcome): void {
    const row = (this.table[key] ??= {});
    const r = (row[c] ??= { runs: 0, ok: 0, fail: 0, rejected: 0 });
    if (outcome === 'rejected') r.rejected++;
    else {
      r.runs++;
      if (outcome === 'ok') r.ok++;
      else r.fail++;
    }
    this.save();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.table, null, 1));
    } catch {
      /* stats are best-effort */
    }
  }
}
