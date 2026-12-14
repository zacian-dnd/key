import path from 'node:path';
import { engineFor, ROOT_AGENT, type AppSettings, type HudEvent, type PermissionDecision, type ProviderId } from '../shared/events';
import {
  isAvailable,
  memberModel,
  memberName,
  memberReady,
  memberSettings,
  pickMember,
  usageText,
  type CrewMember,
  type CrewStatus,
} from '../shared/crew';
import { AgentRunner, type RunOutcome } from './agent';
import { CodexRunner } from './codex';
import { CREW_SERVER, CREW_TOOLS, CrewServer, type CrewContext } from './crew-mcp';
import { MissionLog, sharedInstructions } from './mission';
import { toPublic } from './settings';
import { UsageTracker } from './usage';
import { MissionControl } from './missions';
import { StatsStore, type Outcome } from './stats';
import { fixPrompt, parseVerdict, pickReviewer, reviewPrompt } from './review';
import { localComplete } from './compress';
import { syncInstructions } from './instructions';
import { SkillLibrary, skillsIndex } from './skills';
import { PriorWork } from './port';
import { CATEGORY_LABEL, classifyTask, route, type Category } from '../shared/router';
import type { MissionPrefs, ReviewInfo } from '../shared/missions';

export type TaskStatus = 'ok' | 'failed' | 'stopped';

export interface OrchestratorOptions {
  /** Where KEY keeps mission worktrees and its track record. */
  dataDir: string;
  /** Persist per-project mission settings (e.g. the instruction-sync hash). */
  savePrefs: (projectId: string, patch: Partial<MissionPrefs>) => void;
}

type Runner = AgentRunner | CodexRunner;
type Handler = (e: HudEvent) => void;

interface Slot {
  key: string;
  memberId: string;
  runner: Runner;
  handler: Handler;
}

interface RunCtx {
  settings: AppSettings;
  leadId: string;
  apiCost: number;
  inTok: number;
  outTok: number;
  projectId: string;
  /** The mission's worktree (git checkpoints on), or null when working in the folder directly. */
  ws: string | null;
  /** The user's project folder. */
  repo: string;
}

/**
 * Runs a task with the crew: chooses who leads, briefs models that join with
 * the shared mission log, lets an advisor delegate to the others, and hands
 * work over when a model runs out of usage or can't be reached.
 */
export class Orchestrator {
  private slots: Slot[] = [];
  private log = new MissionLog();
  /** Each project (star system) keeps its own shared mission log. */
  private logs = new Map<string, MissionLog>();
  private projectId = '';
  private crewServer = new CrewServer();
  readonly usage: UsageTracker;
  private busy = false;
  private stopping = false;
  private lastLeadId: string | null = null;
  private working = new Set<string>();
  private activeLead: string | null = null;
  private seq = 0;
  private settings: AppSettings | null = null;
  readonly missions: MissionControl;
  readonly stats: StatsStore;
  /** KEY's skill library (shared with every model on the crew). */
  readonly skills: SkillLibrary;
  /** Earlier requests from other tools, per project (ported projects). */
  readonly prior: PriorWork;
  private opts: OrchestratorOptions;
  /** Latest instruction-file hash per project (settings snapshots can be older). */
  private instrHash = new Map<string, string>();

  constructor(
    private send: (e: HudEvent) => void,
    opts: OrchestratorOptions,
  ) {
    this.opts = opts;
    this.usage = new UsageTracker(send);
    this.usage.onChange = () => this.emitCrew();
    this.missions = new MissionControl(path.join(opts.dataDir, 'worktrees'), (projectId, mission) => send({ kind: 'mission', projectId, mission }));
    this.stats = new StatsStore(path.join(opts.dataDir, 'track-record.json'));
    this.skills = new SkillLibrary(path.join(opts.dataDir, 'skills'), path.join(opts.dataDir, 'skill-plugin'));
    this.prior = new PriorWork(path.join(opts.dataDir, 'prior-work'));
  }

  /**
   * Skills for one run. The Claude engine reads Claude Code's skill folders by
   * itself and gets the library as a plugin; everything else it (or Codex)
   * wouldn't find goes into its instructions as an index.
   */
  private skillsFor(engine: 'claude' | 'codex', s: AppSettings): { index: string; plugins: string[] } {
    try {
      const off = s.skillsOff ?? [];
      const all = this.skills.all(off, s.cwd);
      if (engine === 'codex') return { index: skillsIndex('codex', all), plugins: [] };
      const native = new Set(all.filter((x) => x.source === 'claude').map((x) => x.name));
      const plugin = this.skills.buildPlugin(off, native);
      return { index: skillsIndex('claude', all), plugins: plugin ? [plugin] : [] };
    } catch (e) {
      this.send({ kind: 'notice', message: `Skills couldn't be loaded: ${e instanceof Error ? e.message : e}` });
      return { index: '', plugins: [] };
    }
  }

  // ---------------------------------------------------------------- learning

  private statKey(s: AppSettings, m: CrewMember): string {
    return StatsStore.key(m.provider, memberModel(s, m));
  }

  private learn(s: AppSettings, m: CrewMember, c: Category, outcome: Outcome): void {
    this.stats.record(this.statKey(s, m), c, outcome);
  }

  /** "tests 90% of 10; debugging 50% of 4" — shown to the advisor. */
  private trackText(s: AppSettings, m: CrewMember): string {
    const parts = Object.entries(this.stats.all(this.statKey(s, m)))
      .filter(([, r]) => r && r.runs + r.rejected >= 2)
      .sort((a, b) => b[1]!.runs - a[1]!.runs)
      .slice(0, 4)
      .map(([c, r]) => `${CATEGORY_LABEL[c as Category]} ${Math.round((r!.ok / Math.max(1, r!.runs)) * 100)}% of ${r!.runs}${r!.rejected ? `, ${r!.rejected}× sent back by review` : ''}`);
    return parts.length ? ` | track record: ${parts.join('; ')}` : '';
  }

  // ---------------------------------------------------------------- one instructions file

  syncInstructionsNow(s: AppSettings, prefer?: string): { action: 'none' | 'synced' | 'conflict'; message: string; files?: string[] } {
    if (!s.cwd) return { action: 'none', message: 'No project folder.' };
    try {
      const last = this.instrHash.get(s.activeProjectId) ?? s.mission.instructionsHash;
      const r = syncInstructions(s.cwd, last || undefined, prefer);
      if (r.hash && r.hash !== last) {
        this.instrHash.set(s.activeProjectId, r.hash);
        this.opts.savePrefs(s.activeProjectId, { instructionsHash: r.hash });
      }
      if (r.action === 'synced') return { action: 'synced', message: `Instructions synced from ${r.source} → ${r.written.join(', ')}.` };
      if (r.action === 'conflict')
        return {
          action: 'conflict',
          files: r.conflicting,
          message: `${(r.conflicting ?? []).join(' and ')} were edited separately. Pick the one to keep in the bridge (SHIP SYSTEMS → ONE INSTRUCTIONS FILE).`,
        };
      return { action: 'none', message: r.source ? 'CLAUDE.md, AGENTS.md and GEMINI.md already match.' : 'This project has no CLAUDE.md, AGENTS.md or GEMINI.md yet.' };
    } catch (e) {
      return { action: 'none', message: `Couldn't sync instruction files: ${e instanceof Error ? e.message : e}` };
    }
  }

  // ---------------------------------------------------------------- local compression

  /** Let the local model fold older mission-log entries into a summary (free; runs in the background). */
  private async compressLog(s: AppSettings, log: MissionLog): Promise<void> {
    if (!s.mission.compressLocal || !s.localBaseUrl || !s.localModel) return;
    try {
      const r = await log.compress((prompt) => localComplete({ baseUrl: s.localBaseUrl, model: s.localModel, token: s.localToken }, prompt));
      if (r) this.send({ kind: 'notice', message: `Mission log compressed locally by ${s.localModel}: ${Math.round(r.before / 100) / 10}k → ${Math.round(r.after / 100) / 10}k characters for handoffs.` });
    } catch {
      /* the local server is off: handoffs just use the full recent log */
    }
  }

  get running(): boolean {
    return this.busy;
  }

  // ---------------------------------------------------------------- slots

  private slot(m: CrewMember, role: 'lead' | 'worker'): Slot {
    const engine = engineFor(m.provider);
    const free = this.slots.find(
      (s) => s.memberId === m.id && s.key.includes(`:${role}:`) && !s.runner.running && (s.runner instanceof CodexRunner) === (engine === 'codex'),
    );
    if (free) return free;
    const key = `${m.id}:${role}:${++this.seq}`;
    const slot: Slot = { key, memberId: m.id, handler: () => {}, runner: null as unknown as Runner };
    const emit = (e: HudEvent) => slot.handler(e);
    slot.runner = engine === 'codex' ? new CodexRunner(emit) : new AgentRunner(emit, key);
    this.slots.push(slot);
    return slot;
  }

  /** Switch to another project: its own mission log; model sessions restart in the new folder. */
  setProject(id: string): void {
    if (id === this.projectId) return;
    if (this.projectId) this.logs.set(this.projectId, this.log);
    this.projectId = id;
    this.log = this.logs.get(id) ?? new MissionLog();
    for (const s of this.slots) s.runner.newSession();
    // Models joining this project are briefed from its log on their first turn.
    this.lastLeadId = null;
  }

  newSession(): void {
    for (const s of this.slots) s.runner.newSession();
    this.log.clear();
    this.lastLeadId = null;
    this.usage.newSession();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.slots.map((s) => s.runner.stop()));
  }

  respondPermission(requestId: string, d: PermissionDecision): void {
    for (const s of this.slots) if (s.runner instanceof AgentRunner && s.runner.ownsRequest(requestId)) s.runner.respondPermission(requestId, d);
  }

  // ---------------------------------------------------------------- crew status

  private usable(s: AppSettings) {
    const pub = toPublic(s);
    return (m: CrewMember) => memberReady(pub, m) && this.usage.available(m.provider);
  }

  statuses(s: AppSettings): CrewStatus[] {
    const pub = toPublic(s);
    return s.crew.map((m) => {
      const usage = this.usage.get(m.provider);
      const ready = memberReady(pub, m);
      return {
        member: m,
        name: memberName(s, m),
        ready,
        usage,
        role: m.id === s.advisorId ? 'advisor' : 'member',
        state: this.working.has(m.id) ? 'working' : !ready ? 'offline' : !isAvailable(usage) ? 'exhausted' : 'idle',
      };
    });
  }

  emitCrew(s: AppSettings | null = this.settings): void {
    if (!s) return;
    this.settings = s;
    this.send({ kind: 'crew', members: this.statuses(s), activeId: this.activeLead, mode: s.crewMode });
  }

  async refreshUsage(s: AppSettings): Promise<void> {
    this.settings = s;
    this.emitCrew(s);
    await this.usage.refresh(s);
    this.emitCrew(s);
  }

  private roster(s: AppSettings): string {
    const pub = toPublic(s);
    return s.crew
      .filter((m) => m.enabled)
      .map((m) => {
        const u = this.usage.get(m.provider);
        const state = !memberReady(pub, m) ? 'not set up' : !isAvailable(u) ? 'OUT OF USAGE' : this.working.has(m.id) ? 'busy' : 'available';
        return `- id: ${m.id} | ${memberName(s, m)}${m.id === s.advisorId ? ' (you, the advisor)' : ''} | good at: ${m.skills || '—'}${this.trackText(s, m)} | usage: ${usageText(m.provider, u)} | ${state}`;
      })
      .join('\n');
  }

  // ---------------------------------------------------------------- prompts

  private advisorBrief(s: AppSettings): string {
    return [
      '# You are the ADVISOR of an AI crew in KEY',
      'KEY gives you a crew of AI models from different providers and price points. Get the user’s request done well while spending usage wisely.',
      `- Delegate work that another member can do well — especially when it is cheaper or better suited — with the \`delegate\` tool (MCP server "${CREW_SERVER}"). Write each task as a complete, self-contained brief: goal, relevant files, constraints, acceptance criteria and what to report back. Workers see the shared mission log and the project files, but not your reasoning.`,
      '- Do planning, judgement calls, reviewing and integrating yourself. Small tasks are fine to do yourself too.',
      '- Read each report and check important claims in the files; re-delegate or fix things if needed. Independent tasks can be delegated in parallel.',
      '- Prefer members with usage left. If one runs out mid-task KEY hands its work to the next available member automatically.',
      '- `crew_roster` shows live usage; `mission_log` shows the full shared history.',
      '',
      'Current crew:',
      this.roster(s),
      '',
      'Finish with a concise summary for the user that says which crew member did what.',
    ].join('\n');
  }

  private joinPrompt(prompt: string, member: CrewMember, s: AppSettings, handoff?: { from: string; reason: string }): string {
    const joining = this.lastLeadId !== member.id || handoff;
    const history = this.log.entries.length > 1 ? this.log.brief(12000) : '';
    if (!joining || !history) return prompt;
    const why = handoff
      ? `\n\n${handoff.from} was working on this and had to stop (${handoff.reason}). Continue from where it left off — check the project files for changes it already made instead of redoing them.`
      : '';
    return `[KEY mission handoff] You are joining a mission that other AI models in KEY have been working on. Shared mission log so far:\n\n${history}${why}\n\n---\nThe user's current request:\n${prompt}`;
  }

  // ---------------------------------------------------------------- running

  private async runMember(
    slot: Slot,
    member: CrewMember,
    prompt: string,
    ctx: RunCtx,
    extra: { system?: string; crew?: CrewContext; override?: Partial<AppSettings>; readOnly?: boolean },
  ): Promise<RunOutcome> {
    const s = { ...memberSettings(ctx.settings, member), ...extra.override };
    const engine = engineFor(member.provider);
    const sk = this.skillsFor(engine, s);
    const system = [sharedInstructions(s.cwd, engine), this.prior.brief(ctx.projectId), sk.index, extra.system].filter(Boolean).join('\n\n');
    const reg = extra.crew ? this.crewServer.register(extra.crew) : null;
    this.working.add(member.id);
    this.emitCrew(ctx.settings);
    await this.usage.beforeRun(member.provider, s);
    try {
      let out: RunOutcome;
      if (slot.runner instanceof AgentRunner) {
        out = await slot.runner.run(prompt, s, {
          appendSystem: system || undefined,
          ...(reg ? { mcpServers: { [CREW_SERVER]: { type: 'http', url: reg.url, headers: reg.headers, alwaysLoad: true } }, allowTools: CREW_TOOLS } : {}),
          onRateLimit: (info) => this.usage.onRateLimit(member.provider, info),
          ...(sk.plugins.length ? { plugins: sk.plugins } : {}),
          ...(extra.readOnly ? { disallowTools: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'ExitPlanMode'] } : {}),
        });
      } else {
        out = await slot.runner.run(prompt, s, {
          instructions: system || undefined,
          ...(reg ? { mcp: { name: CREW_SERVER, url: reg.url, headers: reg.headers } } : {}),
        });
      }
      if (member.provider === 'anthropic') ctx.apiCost += out.costUsd;
      ctx.inTok += out.inputTokens;
      ctx.outTok += out.outputTokens;
      if (out.status === 'ok') this.usage.markOk(member.provider);
      return out;
    } finally {
      reg?.release();
      this.usage.afterRun(member.provider, s);
      this.working.delete(member.id);
      this.emitCrew(ctx.settings);
    }
  }

  /** Auto-commit: every step that may have changed files becomes a checkpoint on the mission branch. */
  private checkpointer(ctx: RunCtx, wsPath: string | null, name: string): Handler {
    const open = new Map<string, string>();
    return (e) => {
      if (!wsPath) return;
      if (e.kind === 'tool_start' && (e.op === 'write' || e.op === 'exec')) {
        open.set(e.id, `${e.name} ${e.target.label}`.replace(/\s+/g, ' ').slice(0, 60));
      } else if (e.kind === 'tool_end' && open.has(e.id)) {
        const note = open.get(e.id)!;
        open.delete(e.id);
        this.missions.touch(ctx.projectId, wsPath, name, note);
      }
    };
  }

  /** Lead events go to the HUD as the main agent; status/results are owned by the orchestrator. */
  private leadHandler(name: string, ctx: RunCtx): Handler {
    const hidden = new Set<string>(); // the advisor's raw delegate calls; KEY draws its own DELEGATE entry
    const cp = this.checkpointer(ctx, ctx.ws, name);
    return (e) => {
      if (e.kind === 'tool_start' && e.name === `mcp__${CREW_SERVER}__delegate`) {
        hidden.add(e.id);
        return;
      }
      if (e.kind === 'tool_end' && hidden.delete(e.id)) return;
      cp(e);
      this.log.record(name, e);
      if (e.kind === 'result' || e.kind === 'session') return;
      if (e.kind === 'status' && e.state !== 'waiting' && e.state !== 'running') return;
      this.send(e.kind === 'text' || e.kind === 'thinking' || e.kind === 'tool_start' ? { ...e, who: name } : e);
    };
  }

  /** Worker events become a satellite core: ids are namespaced under the delegation. */
  private workerHandler(name: string, dlg: string, files: Set<string>, cp: Handler = () => {}): Handler {
    const ns = (id: string) => `${dlg}/${id}`;
    const agent = (id: string) => (id === ROOT_AGENT ? dlg : ns(id));
    return (e) => {
      cp(e);
      this.log.record(name, e);
      switch (e.kind) {
        case 'tool_start':
          if (e.op === 'write' && e.target.kind === 'file') files.add(e.target.key);
          this.send({ ...e, id: ns(e.id), agentId: agent(e.agentId), who: name });
          return;
        case 'tool_end':
          this.send({ ...e, id: ns(e.id) });
          return;
        case 'agent_spawn':
          this.send({ ...e, id: ns(e.id), parentId: agent(e.parentId) });
          return;
        case 'text':
        case 'thinking':
          this.send({ ...e, agentId: agent(e.agentId), who: name });
          return;
        case 'status':
          if (e.state === 'waiting' || e.state === 'running') this.send(e);
          return;
        case 'result':
        case 'session':
        case 'todos':
          return;
        default:
          this.send(e);
      }
    };
  }

  private async delegate(ctx: RunCtx, memberId: string, task: string, title: string | undefined, signal: AbortSignal): Promise<string> {
    const s = ctx.settings;
    const usable = this.usable(s);
    const wanted = s.crew.find((m) => m.id === memberId);
    if (!wanted) return `No crew member has id "${memberId}". Crew:\n${this.roster(s)}`;
    const lead = s.crew.find((m) => m.id === ctx.leadId)!;
    const leadName = memberName(s, lead);
    const tried = new Set<string>();
    let member: CrewMember | null = usable(wanted) ? wanted : pickMember(s.crew, usable, { skip: new Set([ctx.leadId]) }) ?? pickMember(s.crew, usable);
    const notes: string[] = [];
    if (member && member !== wanted) notes.push(`${memberName(s, wanted)} isn't available right now, so ${memberName(s, member)} took this task.`);
    const label = (title || task).replace(/\s+/g, ' ').slice(0, 60);

    const category = classifyTask(`${title ?? ''} ${task}`);
    while (member && !signal.aborted && !this.stopping) {
      tried.add(member.id);
      const name = memberName(s, member);
      const dlg = `dlg-${++this.seq}`;
      const files = new Set<string>();
      // parallel workers each get their own worktree, merged back when they finish
      const fork = ctx.ws ? await this.missions.fork(ctx.projectId, name.split(' · ')[0]) : null;
      const cwd = fork?.path ?? s.cwd;
      this.send({ kind: 'tool_start', id: dlg, agentId: ROOT_AGENT, name: 'Delegate', op: 'spawn', target: { kind: 'agent', key: 'agent', label: name, detail: task }, input: { to: name, task: label }, who: leadName });
      this.send({ kind: 'agent_spawn', id: dlg, parentId: ROOT_AGENT, description: `${name} · ${label}`, subagentType: 'CREW' });
      this.log.add(leadName, 'delegate', `to ${name}: ${task}`);
      const slot = this.slot(member, 'worker');
      slot.handler = this.workerHandler(name, dlg, files, this.checkpointer(ctx, fork?.path ?? null, name));
      const prompt = [
        `You are ${name}, a member of an AI crew in KEY. The crew's advisor (${leadName}) assigned you a task.`,
        this.log.entries.length > 1 ? `\nShared mission log so far:\n${this.log.brief(8000)}` : '',
        `\n## Your task\n${task}`,
        `\nWork in ${cwd}. Do the whole task. Finish with a short report: what you did, files you changed, and anything the advisor needs to know.`,
      ].join('\n');
      const onAbort = () => void slot.runner.stop();
      signal.addEventListener('abort', onAbort);
      const out = await this.runMember(slot, member, prompt, ctx, { override: { cwd } });
      signal.removeEventListener('abort', onAbort);
      let merge = '';
      if (fork) {
        const j = await this.missions.join(ctx.projectId, fork, name);
        if (!j.ok)
          merge = `\nKEY could not merge ${name}'s work into the mission automatically${j.conflicts.length ? ` (both changed: ${j.conflicts.join(', ')})` : ''}. Its changes are kept on branch ${fork.branch}; integrate them by hand (e.g. \`git merge ${fork.branch}\` in ${s.cwd}) or redo the task.`;
      }
      this.send({ kind: 'tool_end', id: dlg, isError: out.status !== 'ok', summary: (out.text || out.error || '').slice(0, 1500) });

      if (out.status === 'ok') {
        this.learn(s, member, category, 'ok');
        this.log.add(name, 'result', out.text);
        return [
          ...notes,
          `Report from ${name}:`,
          out.text || '(no report)',
          files.size ? `\nFiles changed: ${[...files].join(', ')}` : '',
          merge,
        ].join('\n');
      }
      if (out.status === 'failed' && (out.failure === 'exhausted' || out.failure === 'unavailable') && s.failover) {
        this.usage.markOut(member.provider, out.failure, out.error ?? '');
        const next = pickMember(s.crew, usable, { skip: tried });
        if (next) {
          const reason = out.failure === 'exhausted' ? 'out of usage' : 'unreachable';
          this.send({ kind: 'handoff', from: name, to: memberName(s, next), reason });
          this.log.add('KEY', 'handoff', `${name} is ${reason}; ${memberName(s, next)} takes over the task.`);
          notes.push(`${name} was ${reason}, so ${memberName(s, next)} continued the task.`);
          task = `${task}\n\n(${name} started on this and had to stop because it is ${reason}. Check the project files for anything it already changed and continue from there.)`;
          member = next;
          continue;
        }
      }
      if (out.status === 'failed' && out.failure === 'other') this.learn(s, member, category, 'fail');
      this.log.add(name, 'error', out.error ?? out.status);
      return [...notes, `${name} could not finish the task: ${out.status === 'stopped' ? 'stopped by the user' : out.error}`, merge].join('\n');
    }
    return [...notes, 'No crew member is available to take this task (all out of usage or not set up). Do it yourself or tell the user.'].join('\n');
  }

  /** One cross-review pass: a model from another family reads the diff (read-only) and gives a verdict. */
  private async review(ctx: RunCtx, reviewer: CrewMember, author: CrewMember, task: string, d: { diff: string; stat: string }, round: number) {
    const s = ctx.settings;
    const rName = memberName(s, reviewer);
    const aName = memberName(s, author);
    const id = `rev-${++this.seq}`;
    this.send({ kind: 'review', stage: 'start', reviewer: rName, author: aName, round });
    this.send({ kind: 'tool_start', id, agentId: ROOT_AGENT, name: 'Review', op: 'spawn', target: { kind: 'agent', key: 'agent', label: rName, detail: `Cross review of ${aName}'s changes` }, input: { reviewer: rName, round }, who: aName });
    this.send({ kind: 'agent_spawn', id, parentId: ROOT_AGENT, description: `${rName} · cross review`, subagentType: 'REVIEW' });
    const slot = this.slot(reviewer, 'worker');
    slot.handler = this.workerHandler(rName, id, new Set());
    const out = await this.runMember(slot, reviewer, reviewPrompt(task, d.diff, d.stat, aName), ctx, { override: { permissionMode: 'plan' }, readOnly: true });
    const v = out.status === 'ok' ? parseVerdict(out.text) : null;
    this.send({ kind: 'tool_end', id, isError: !v?.approved, summary: (out.text || out.error || '').slice(0, 1500) });
    if (v) {
      this.log.add(rName, 'result', `Review of ${aName}'s changes: ${v.approved ? 'APPROVED' : 'CHANGES REQUESTED'}\n${v.findings}`);
      this.send({ kind: 'review', stage: 'verdict', reviewer: rName, author: aName, round, approved: v.approved, findings: v.findings.slice(0, 4000) });
    } else {
      this.send({ kind: 'review', stage: 'verdict', reviewer: rName, author: aName, round, findings: `The review could not run: ${out.error ?? out.status}` });
    }
    return { out, verdict: v, name: rName };
  }

  /**
   * After the lead finished: cross review (if on and there's something to
   * apply), let the author fix what the reviewer found, then apply the
   * mission (if auto-apply is on). Returns a line for the user's report.
   */
  private async finishMission(ctx: RunCtx, task: string, author: CrewMember, category: Category, prefs: MissionPrefs): Promise<string> {
    const s = ctx.settings;
    const pid = ctx.projectId;
    const aName = memberName(s, author);
    await this.missions.flush(pid, ctx.ws!, aName);
    let d = await this.missions.diff(pid)?.catch(() => null);
    if (!d || !d.files.length) {
      this.missions.setStatus(pid, 'active', { message: 'No file changes yet — the mission continues with your next instruction.' });
      return '';
    }
    let approved = true;
    let review: ReviewInfo | undefined;
    if (prefs.review) {
      const usable = this.usable(s);
      for (let round = 1; round <= 2 && !this.stopping; round++) {
        const reviewer = pickReviewer(s.crew, author, usable, prefs.reviewerId);
        if (!reviewer) {
          this.send({ kind: 'notice', message: 'Cross review is on, but no other model in the crew is available to review. Add a model from another provider.' });
          approved = false;
          review = { reviewer: '—', approved: false, findings: 'No reviewer available.', rounds: round - 1 };
          break;
        }
        this.activeLead = reviewer.id;
        const r = await this.review(ctx, reviewer, author, task, d, round);
        if (!r.verdict) {
          approved = false;
          review = { reviewer: r.name, approved: false, findings: `The review could not run: ${r.out.error ?? r.out.status}`, rounds: round };
          break;
        }
        review = { reviewer: r.name, approved: r.verdict.approved, findings: r.verdict.findings.slice(0, 4000), rounds: round };
        this.missions.setStatus(pid, 'active', { review });
        if (r.verdict.approved) {
          approved = true;
          break;
        }
        approved = false;
        this.learn(s, author, category, 'rejected');
        if (round === 2) break;
        // the author fixes what the reviewer found, in the same conversation
        this.activeLead = author.id;
        const slot = this.slot(author, 'lead');
        slot.handler = this.leadHandler(aName, ctx);
        const fix = await this.runMember(slot, author, fixPrompt(r.name, r.verdict.findings), ctx, {});
        if (fix.status !== 'ok') break;
        this.log.add(aName, 'result', fix.text);
        await this.missions.flush(pid, ctx.ws!, aName, 'fixes from review');
        d = (await this.missions.diff(pid)?.catch(() => null)) ?? d;
      }
      this.activeLead = author.id;
    }
    const verdict = review ? `Cross review by ${review.reviewer}: ${review.approved ? 'approved' : 'changes still requested'}${review.rounds > 1 ? ` after ${review.rounds} rounds` : ''}.` : '';
    if (!approved) {
      this.missions.setStatus(pid, 'rejected', {
        review,
        message: 'Not applied: the reviewer still found problems. Look at the findings, then give the crew another instruction, APPLY ANYWAY or DISCARD.',
      });
      return `${verdict} Your folder is unchanged — the work waits on branch ${this.missions.get(pid)?.branch}.`;
    }
    if (!prefs.autoApply) {
      this.missions.setStatus(pid, 'pending', { review, message: `${d.files.length} changed file${d.files.length === 1 ? '' : 's'} ready. Press APPLY to put them in your folder.` });
      return `${verdict} The changes are ready on branch ${this.missions.get(pid)?.branch} — press APPLY to put them in your folder.`.trim();
    }
    if (review) this.missions.setStatus(pid, 'active', { review });
    const r = await this.missions.apply(pid);
    if (r.ok && prefs.syncInstructions) this.syncInstructionsNow({ ...s, cwd: ctx.repo });
    return `${verdict} ${r.ok ? r.message : `Not applied: ${r.message}`}`.trim();
  }

  async runTask(prompt: string, s0: AppSettings): Promise<TaskStatus> {
    if (this.busy) {
      this.send({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
      return 'failed';
    }
    this.busy = true;
    this.stopping = false;
    this.settings = s0;
    const t0 = Date.now();
    const prefs = s0.mission;
    const ctx: RunCtx = { settings: s0, leadId: '', apiCost: 0, inTok: 0, outTok: 0, projectId: s0.activeProjectId, ws: null, repo: s0.cwd };
    const log = this.log;
    this.send({ kind: 'status', state: 'running' });
    log.add('USER', 'user', prompt);

    try {
      // one instructions file for every model
      if (prefs.syncInstructions) {
        const r = this.syncInstructionsNow(s0);
        if (r.action !== 'none') this.send({ kind: 'notice', message: r.message });
      }
      // each mission on its own branch + worktree
      if (prefs.checkpoints) {
        const m = await this.missions.begin(s0.activeProjectId, s0.cwd, prompt.split('\n')[0].slice(0, 80)).catch((e: unknown) => ({ error: `Checkpoints are off for this mission: ${e instanceof Error ? e.message : e}` }));
        if ('error' in m) this.send({ kind: 'notice', message: m.error });
        else {
          ctx.ws = m.ws.path;
          ctx.settings = { ...s0, cwd: m.ws.path };
          if (!m.resumed) this.lastLeadId = null; // a fresh worktree: models are briefed from the log
        }
      }
      const s = ctx.settings;
      if (s.crewMode === 'advisor') await this.crewServer.start();

      const usable = this.usable(s);
      const category = classifyTask(prompt);
      const tried = new Set<string>();
      let order: CrewMember[] | null = null;
      if (s.crewMode === 'routed') {
        const ranked = route(prompt, {
          crew: s.crew,
          usable,
          model: (m) => memberModel(s, m),
          leftPct: (m) => this.usage.get(m.provider).leftPct,
          record: (m, c) => this.stats.get(this.statKey(s, m), c),
        });
        order = ranked.map((r) => r.member);
        if (ranked[0]) this.send({ kind: 'routed', member: memberName(s, ranked[0].member), category: CATEGORY_LABEL[ranked[0].category], reason: ranked[0].reason });
      }
      const next = (): CrewMember | null =>
        order ? order.find((m) => !tried.has(m.id)) ?? null : pickMember(s.crew, usable, tried.size ? { skip: tried } : { preferId: s.advisorId });
      let lead = next();
      let handoff: { from: string; reason: string } | undefined;
      let out: RunOutcome | null = null;

      if (!lead) {
        const why = s.crew.some((m) => m.enabled)
          ? 'Every crew member is out of usage or not set up. Open CONFIG to add a connection or another model.'
          : 'Your crew is empty. Open CONFIG and add at least one model.';
        this.send({ kind: 'error', message: why });
        this.send({ kind: 'status', state: 'error', note: 'No model available' });
        return 'failed';
      }
      while (lead) {
        tried.add(lead.id);
        ctx.leadId = lead.id;
        this.activeLead = lead.id;
        const name = memberName(s, lead);
        const slot = this.slot(lead, 'lead');
        slot.handler = this.leadHandler(name, ctx);
        const crewCtx: CrewContext | undefined =
          s.crewMode === 'advisor'
            ? {
                roster: () => this.roster(s),
                delegate: (id, task, title, signal) => this.delegate(ctx, id, task, title, signal),
                missionLog: (n) => log.full(n),
              }
            : undefined;
        out = await this.runMember(slot, lead, this.joinPrompt(prompt, lead, s, handoff), ctx, {
          system: crewCtx ? this.advisorBrief(s) : undefined,
          crew: crewCtx,
        });
        this.lastLeadId = lead.id;
        if (out.status === 'failed' && (out.failure === 'exhausted' || out.failure === 'unavailable') && s.failover && !this.stopping) {
          this.usage.markOut(lead.provider, out.failure, out.error ?? '');
          const nxt = next();
          if (nxt) {
            const reason = out.failure === 'exhausted' ? 'out of usage' : 'unreachable';
            this.send({ kind: 'notice', message: `${name}: ${(out.error ?? '').split('\n')[0].slice(0, 140)}` });
            this.send({ kind: 'handoff', from: name, to: memberName(s, nxt), reason });
            log.add('KEY', 'handoff', `${name} is ${reason}; ${memberName(s, nxt)} takes over.`);
            handoff = { from: name, reason };
            lead = nxt;
            continue;
          }
        }
        break;
      }

      if (!out || !lead) return 'failed';
      if (out.status === 'ok') this.learn(s, lead, category, 'ok');
      else if (out.status === 'failed' && out.failure === 'other') this.learn(s, lead, category, 'fail');

      if (out.status === 'ok') {
        log.add(memberName(s, lead), 'result', out.text);
        let tail = '';
        if (ctx.ws) {
          this.send({ kind: 'status', state: 'running', note: prefs.review ? 'Cross review' : 'Checkpoint' });
          tail = await this.finishMission(ctx, prompt, lead, category, prefs).catch((e: unknown) => `Mission bookkeeping failed: ${e instanceof Error ? e.message : e}`);
        }
        this.send({
          kind: 'result',
          success: true,
          text: tail ? `${out.text}\n\n— ${tail}` : out.text,
          costUsd: ctx.apiCost,
          durationMs: Date.now() - t0,
          turns: out.turns,
          inputTokens: ctx.inTok,
          outputTokens: ctx.outTok,
        });
        this.send({ kind: 'status', state: 'idle' });
        return 'ok';
      }
      if (ctx.ws) await this.missions.flush(ctx.projectId, ctx.ws, memberName(s, lead));
      if (out.status === 'stopped') {
        this.send({ kind: 'status', state: 'idle', note: 'Stopped' });
        return 'stopped';
      }
      const msg = out.error ?? 'The task failed.';
      this.send({ kind: 'error', message: msg });
      this.send({ kind: 'result', success: false, text: '', costUsd: ctx.apiCost, durationMs: Date.now() - t0, turns: out.turns, inputTokens: ctx.inTok, outputTokens: ctx.outTok });
      this.send({ kind: 'status', state: 'error', note: msg.split('\n')[0].slice(0, 80) });
      return 'failed';
    } finally {
      this.busy = false;
      this.activeLead = null;
      this.emitCrew(s0);
      void this.compressLog(s0, log);
    }
  }
}

export type { ProviderId };
