import fs from 'node:fs';
import path from 'node:path';
import type { HudEvent } from '../shared/events.ts';
import { compressPrompt } from './compress.ts';

export interface LogEntry {
  t: number;
  who: string;
  kind: 'user' | 'say' | 'action' | 'error' | 'result' | 'handoff' | 'delegate';
  text: string;
}

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
};

/**
 * The shared memory of a KEY session: every prompt, reply, action and handoff,
 * from every model. Whichever model takes over next is briefed from it, so a
 * switch doesn't lose context.
 */
export class MissionLog {
  entries: LogEntry[] = [];
  /** Locally compressed summary of entries[0 .. digestUpto). */
  digest = '';
  digestUpto = 0;
  private compressing = false;

  clear(): void {
    this.entries = [];
    this.digest = '';
    this.digestUpto = 0;
  }

  add(who: string, kind: LogEntry['kind'], text: string): void {
    if (!text.trim()) return;
    this.entries.push({ t: Date.now(), who, kind, text });
    if (this.entries.length > 2000) {
      const drop = this.entries.length - 2000;
      this.entries.splice(0, drop);
      this.digestUpto = Math.max(0, this.digestUpto - drop);
    }
  }

  /**
   * Fold older entries into the digest with a (local) model. Keeps the most
   * recent `keepRecent` entries verbatim. Returns sizes before/after, or null
   * when there wasn't enough new material.
   */
  async compress(complete: (prompt: string) => Promise<string>, keepRecent = 12, minNew = 16): Promise<{ before: number; after: number } | null> {
    const upto = this.entries.length - keepRecent;
    if (this.compressing || upto - this.digestUpto < minNew) return null;
    this.compressing = true;
    try {
      const chunk = this.entries.slice(this.digestUpto, upto).map((e) => this.line(e)).join('\n');
      const before = this.digest.length + chunk.length;
      const digest = await complete(compressPrompt(this.digest, chunk));
      this.digest = digest.slice(0, 6000);
      this.digestUpto = upto;
      return { before, after: this.digest.length };
    } finally {
      this.compressing = false;
    }
  }

  private line(e: LogEntry): string {
    const tag = { user: 'USER', say: e.who, action: `${e.who} ▸`, error: `${e.who} ✕`, result: `${e.who} ✓`, handoff: 'KEY', delegate: `${e.who} →` }[e.kind];
    const limit = e.kind === 'user' || e.kind === 'result' ? 1500 : e.kind === 'say' ? 700 : 220;
    return `- **${tag}**: ${clip(e.text, limit)}`;
  }

  /** Record what a model did from its HUD events. */
  record(who: string, e: HudEvent): void {
    switch (e.kind) {
      case 'text':
        this.add(who, 'say', e.text);
        return;
      case 'tool_start': {
        const detail = (e.target.detail ?? e.target.key).split('\n')[0];
        this.add(who, 'action', `${e.name} ${clip(detail, 160)}`);
        return;
      }
      case 'tool_end':
        if (e.isError) this.add(who, 'error', `tool failed: ${clip(e.summary, 200)}`);
        return;
      case 'error':
        this.add(who, 'error', clip(e.message, 300));
        return;
      default:
        return;
    }
  }

  /** The last user request. */
  lastRequest(): string {
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i].kind === 'user') return this.entries[i].text;
    return '';
  }

  /**
   * A compact Markdown brief for a model joining the mission. Keeps the most
   * recent activity within `maxChars`, newest last.
   */
  brief(maxChars = 12000): string {
    if (!this.entries.length) return '';
    const head = this.digest ? `Summary of earlier work (compressed locally):\n${this.digest}\n\nRecent activity:\n` : '';
    const budget = maxChars - head.length;
    const start = this.digest ? this.digestUpto : 0;
    const lines: string[] = [];
    let size = 0;
    for (let i = this.entries.length - 1; i >= start; i--) {
      const line = this.line(this.entries[i]);
      if (size + line.length > budget) {
        lines.push(`- … ${i + 1 - start} earlier entries omitted (ask for the full mission log if you need them)`);
        break;
      }
      lines.push(line);
      size += line.length + 1;
    }
    return head + lines.reverse().join('\n');
  }

  /** The full log as text (for the advisor's mission_log tool), uncompressed. */
  full(maxChars = 60000): string {
    const lines = this.entries.map((e) => this.line(e));
    let out = lines.join('\n');
    if (out.length > maxChars) out = '… (older entries omitted)\n' + out.slice(out.length - maxChars);
    return out;
  }
}

const INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md', '.cursorrules'];

/** Project instruction files that some engine reads natively — shared with every model. */
export function readInstructionFiles(cwd: string, maxEach = 20000): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  for (const name of INSTRUCTION_FILES) {
    try {
      const p = path.join(cwd, name);
      if (!fs.statSync(p).isFile()) continue;
      const text = fs.readFileSync(p, 'utf8');
      out.push({ name, text: text.length > maxEach ? text.slice(0, maxEach) + '\n…(truncated)' : text });
    } catch {
      /* not there */
    }
  }
  return out;
}

/**
 * Instruction files the given engine would NOT load on its own, formatted for
 * its system prompt. (Claude Code reads CLAUDE.md; Codex reads AGENTS.md and,
 * via KEY's config, falls back to CLAUDE.md.)
 */
export function sharedInstructions(cwd: string, engine: 'claude' | 'codex'): string {
  const files = readInstructionFiles(cwd);
  const hasAgents = files.some((f) => f.name === 'AGENTS.md');
  const native = new Set(engine === 'claude' ? ['CLAUDE.md'] : hasAgents ? ['AGENTS.md'] : ['CLAUDE.md']);
  const extra = files.filter((f) => !native.has(f.name));
  if (!extra.length) return '';
  return (
    'Project instruction files written for other AI tools (follow them too):\n\n' +
    extra.map((f) => `<file name="${f.name}">\n${f.text}\n</file>`).join('\n\n')
  );
}
