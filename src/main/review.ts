// Cross review: a different model reviews a mission's changes before they are applied.
import { engineFor, type ProviderId } from '../shared/events.ts';
import type { CrewMember } from '../shared/crew.ts';

/** Model families: a reviewer from another family catches different mistakes. */
export function family(p: ProviderId): 'anthropic' | 'openai' | 'deepseek' | 'local' {
  if (p === 'anthropic' || p === 'claude-plan') return 'anthropic';
  if (p === 'openai' || p === 'chatgpt') return 'openai';
  return p;
}

/**
 * Pick the reviewer for work by `author`: the configured one if usable,
 * otherwise a member from a different model family, otherwise a different model.
 */
export function pickReviewer(crew: CrewMember[], author: CrewMember, usable: (m: CrewMember) => boolean, preferredId: string | null): CrewMember | null {
  const ok = (m: CrewMember) => m.enabled && m.id !== author.id && usable(m);
  const pref = preferredId ? crew.find((m) => m.id === preferredId) : undefined;
  if (pref && ok(pref)) return pref;
  const otherFamily = crew.find((m) => ok(m) && family(m.provider) !== family(author.provider));
  if (otherFamily) return otherFamily;
  // same family but a different engine still differs (e.g. Claude Code vs Codex), else any other model
  return crew.find((m) => ok(m) && engineFor(m.provider) !== engineFor(author.provider)) ?? crew.find((m) => ok(m) && m.model !== author.model) ?? null;
}

export interface Verdict {
  approved: boolean;
  /** The reviewer's findings, ready to hand back to the author. */
  findings: string;
}

/** Read the reviewer's verdict line. No clear verdict counts as "changes requested". */
export function parseVerdict(text: string): Verdict {
  const m = [...text.matchAll(/VERDICT\s*[:=-]\s*\**\s*(APPROVE[D]?|CHANGES(?:[ _]REQUESTED)?|REJECT(?:ED)?)/gi)].pop();
  const approved = !!m && /^APPROVE/i.test(m[1]);
  const findings = text.replace(/VERDICT\s*[:=-][^\n]*/gi, '').trim();
  return { approved, findings };
}

export function reviewPrompt(task: string, diff: string, stat: string, author: string): string {
  return [
    `You are the code REVIEWER for an AI crew in KEY. ${author} made the changes below for this task:`,
    '',
    `> ${task.replace(/\n/g, '\n> ')}`,
    '',
    'Review them before they are applied to the user’s project. You may read files in the project to check context, but do not change anything.',
    'Look for: bugs and logic errors, things the task asked for that are missing, broken edge cases, security problems, and changes that break other code. Ignore style nitpicks.',
    '',
    `Changed files:\n${stat || '(none)'}`,
    '',
    '```diff',
    diff,
    '```',
    '',
    'Reply with a short list of concrete problems (file, what is wrong, how to fix), or say it looks good.',
    'End with exactly one line: `VERDICT: APPROVE` if it can be applied as is, or `VERDICT: CHANGES` if the author must fix something first.',
  ].join('\n');
}

export function fixPrompt(reviewer: string, findings: string): string {
  return [
    `${reviewer} reviewed your changes and asked for fixes before they can be applied:`,
    '',
    findings,
    '',
    'Fix these problems in the project now. If you disagree with a point, explain why briefly instead of changing it.',
  ].join('\n');
}
