// Smart routing: send each task to the crew member that fits it best —
// strong models for planning and hard problems, cheap or local ones for
// tests, renames and boilerplate — and learn from how each one did.

import type { CrewMember } from './crew.ts';

export type Category = 'plan' | 'debug' | 'code' | 'tests' | 'refactor' | 'docs' | 'boilerplate' | 'research' | 'review' | 'other';
export type Tier = 'strong' | 'mid' | 'cheap';

export const CATEGORY_LABEL: Record<Category, string> = {
  plan: 'planning & architecture',
  debug: 'debugging',
  code: 'feature work',
  tests: 'tests',
  refactor: 'refactors & renames',
  docs: 'docs & comments',
  boilerplate: 'boilerplate & scaffolding',
  research: 'research',
  review: 'code review',
  other: 'general',
};

const WORDS: Record<Exclude<Category, 'other'>, RegExp> = {
  plan: /\b(plan|architect\w*|design|strategy|approach|roadmap|structure|system design|propose|spec|outline)\b/i,
  debug: /\b(bug|debug|fix|crash\w*|error|exception|broken|fail\w*|traceback|stack ?trace|why (does|is)|not working|regression|leak)\b/i,
  code: /\b(implement|add|build|create|feature|support|integrate|endpoint|component|page|screen|animation|script)\b/i,
  tests: /\b(tests?|unit tests?|spec|coverage|jest|pytest|vitest|mocha|e2e|test suite)\b/i,
  refactor: /\b(rename|refactor|move|extract|reorgani[sz]e|clean ?up|tidy|simplif\w*|split|dedupe)\b/i,
  docs: /\b(docs?|documentation|readme|comment\w*|docstring\w*|changelog|explain|describe)\b/i,
  boilerplate: /\b(boilerplate|scaffold\w*|stub\w*|template|skeleton|config(ure|uration)?|setup|set up|lint\w*|format\w*|types?)\b/i,
  research: /\b(research|compare|find out|look up|investigate|which library|best way|search the web|latest)\b/i,
  review: /\b(review|audit|check (the|my) code|second opinion|critique)\b/i,
};

/** Generic change verbs: a weak hint of feature work that any specific word outweighs. */
const CHANGE_VERBS = /\b(update|change|modify|edit|improve|tweak)\b/gi;

/** Rough task category from its wording. */
export function classifyTask(text: string): Category {
  let best: Category = 'other';
  let bestScore = 0;
  const verbs = (text.match(CHANGE_VERBS)?.length ?? 0) * 0.5;
  if (verbs) {
    best = 'code';
    bestScore = verbs;
  }
  for (const [cat, re] of Object.entries(WORDS) as [Exclude<Category, 'other'>, RegExp][]) {
    const m = text.match(new RegExp(re.source, 'gi'));
    // earlier categories win ties: planning beats "add", debugging beats "tests"
    const score = (m?.length ?? 0) * (cat === 'plan' || cat === 'debug' || cat === 'review' ? 1.3 : 1);
    if (score > bestScore) {
      best = cat;
      bestScore = score;
    }
  }
  return best;
}

/** How capable / expensive a member is, from its model name and provider. */
export function tierOf(m: Pick<CrewMember, 'provider' | 'model'>, resolvedModel = m.model): Tier {
  const id = (resolvedModel || '').toLowerCase();
  if (m.provider === 'local') return 'cheap';
  if (/haiku|mini|nano|flash|lite|small/.test(id)) return 'cheap';
  if (/opus|fable|mythos|\bo\d|gpt-5(?![\w.-]*mini)|-pro\b|ultra/.test(id)) return 'strong';
  if (m.provider === 'deepseek') return 'mid';
  if (!id && (m.provider === 'chatgpt' || m.provider === 'openai')) return 'strong'; // Codex default
  return 'mid';
}

/** Which tier each kind of task deserves (preference weights). */
const WANT: Record<Category, Record<Tier, number>> = {
  plan: { strong: 1, mid: 0.45, cheap: 0.05 },
  debug: { strong: 1, mid: 0.55, cheap: 0.15 },
  review: { strong: 1, mid: 0.6, cheap: 0.15 },
  research: { strong: 0.7, mid: 0.8, cheap: 0.35 },
  code: { strong: 0.75, mid: 0.9, cheap: 0.45 },
  tests: { strong: 0.35, mid: 0.75, cheap: 0.9 },
  refactor: { strong: 0.3, mid: 0.7, cheap: 0.95 },
  docs: { strong: 0.3, mid: 0.7, cheap: 0.95 },
  boilerplate: { strong: 0.2, mid: 0.6, cheap: 1 },
  other: { strong: 0.7, mid: 0.8, cheap: 0.6 },
};

const STOP = new Set(['with', 'that', 'this', 'from', 'into', 'your', 'have', 'good', 'great', 'cheap', 'cheapest', 'strong', 'free', 'fast', 'very', 'work', 'model', 'edit', 'make', 'some', 'more', 'like', 'code']);

export interface TrackRecord {
  runs: number;
  ok: number;
  fail: number;
  /** Times a reviewer sent its work back. */
  rejected: number;
}

/** Success rate with a gentle prior, so one result doesn't dominate. */
export function successRate(r: TrackRecord | undefined): number {
  if (!r) return 0.7;
  return (r.ok + 1.4) / (r.runs + r.rejected + 2);
}

export interface RouteChoice {
  member: CrewMember;
  category: Category;
  score: number;
  reason: string;
}

export interface RouteInput {
  crew: CrewMember[];
  usable: (m: CrewMember) => boolean;
  model: (m: CrewMember) => string;
  /** 0–100 % of plan left, if known. */
  leftPct: (m: CrewMember) => number | undefined;
  record: (m: CrewMember, c: Category) => TrackRecord | undefined;
}

/** Rank the usable crew for a task; best first. */
export function route(task: string, input: RouteInput): RouteChoice[] {
  const category = classifyTask(task);
  const words = task.toLowerCase();
  const out: RouteChoice[] = [];
  for (const m of input.crew) {
    if (!m.enabled || !input.usable(m)) continue;
    const tier = tierOf(m, input.model(m));
    const fit = WANT[category][tier];
    const skills = m.skills.toLowerCase();
    // the user's own description of the member counts a lot ("great at Blender", "tests")
    const overlap = new Set(
      skills
        .split(/[^a-z0-9+#]+/)
        .map((w) => w.replace(/s$/, ''))
        .filter((w) => w.length > 3 && !STOP.has(w) && words.includes(w)),
    ).size;
    const skillHit = (WORDS[category as Exclude<Category, 'other'>]?.test(skills) ? 0.35 : 0) + Math.min(0.9, overlap * 0.3);
    const rec = input.record(m, category);
    const learned = successRate(rec);
    // the more results we have, the more they count
    const confidence = rec ? Math.min(1, (rec.runs + rec.rejected) / 5) : 0;
    const left = input.leftPct(m);
    const usage = left === undefined ? 0 : left < 10 ? -1 : left < 25 ? -0.3 : 0;
    const free = m.provider === 'local' && WANT[category].cheap >= 0.9 ? 0.1 : 0;
    const score = fit * 1.2 + skillHit + (learned - 0.7) * 2 * confidence + usage + free;
    const bits = [`${tier} model for ${CATEGORY_LABEL[category]}`];
    if (skillHit) bits.push('matches its skills');
    if (rec && rec.runs >= 2) bits.push(`${Math.round((rec.ok / Math.max(1, rec.runs)) * 100)}% success on ${CATEGORY_LABEL[category]} (${rec.runs} runs)`);
    if (usage) bits.push(`low on usage (${Math.round(left!)}% left)`);
    out.push({ member: m, category, score, reason: bits.join(' · ') });
  }
  return out.sort((a, b) => b.score - a.score);
}
