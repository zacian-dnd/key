// One instructions file: keep CLAUDE.md, AGENTS.md, GEMINI.md… identical, so
// every model follows the same project rules.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const INSTRUCTION_TARGETS = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];

export interface SyncResult {
  action: 'none' | 'synced' | 'conflict';
  /** The file whose content won. */
  source?: string;
  written: string[];
  /** Files that disagree and need the user to pick (conflict). */
  conflicting?: string[];
  /** Hash of the content now shared by every file (remember it for next time). */
  hash?: string;
}

export const contentHash = (s: string) => createHash('sha256').update(s.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);

/**
 * Make every instruction file match.
 * - All present files identical → create the missing ones.
 * - Exactly one distinct edit since the last sync → it wins and is copied to the others.
 * - Otherwise (several different edits, or a first sync where files disagree) → conflict,
 *   nothing is written, unless `prefer` names the file to use.
 */
export function syncInstructions(cwd: string, lastHash: string | undefined, prefer?: string, targets = INSTRUCTION_TARGETS): SyncResult {
  const files = targets.map((name) => {
    const p = path.join(cwd, name);
    let text: string | null = null;
    try {
      text = fs.readFileSync(p, 'utf8');
    } catch {
      /* missing */
    }
    return { name, p, text, h: text === null ? '' : contentHash(text) };
  });
  const present = files.filter((f) => f.text !== null);
  if (!present.length) return { action: 'none', written: [] };

  const distinct = [...new Set(present.map((f) => f.h))];
  let winner = present[0];
  if (prefer) {
    const pf = present.find((f) => f.name === prefer);
    if (!pf) return { action: 'none', written: [] };
    winner = pf;
  } else if (distinct.length > 1) {
    const edited = distinct.filter((h) => h !== lastHash);
    if (!lastHash || edited.length !== 1) {
      return { action: 'conflict', written: [], conflicting: present.filter((f) => !lastHash || f.h !== lastHash).map((f) => f.name) };
    }
    winner = present.find((f) => f.h === edited[0])!;
  }

  const written: string[] = [];
  for (const f of files) {
    if (f.h === winner.h) continue;
    fs.writeFileSync(f.p, winner.text!);
    written.push(f.name);
  }
  return { action: written.length ? 'synced' : 'none', source: winner.name, written, hash: winner.h };
}
