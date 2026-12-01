import { engineFor, ROOT_AGENT, type AppSettings, type HudEvent, type PermissionDecision, type ProviderId } from '../shared/events';
import {
  isAvailable,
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

  constructor(private send: (e: HudEvent) => void) {
    this.usage = new UsageTracker(send);
    this.usage.onChange = () => this.emitCrew();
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
        return `- id: ${m.id} | ${memberName(s, m)}${m.id === s.advisorId ? ' (you, the advisor)' : ''} | good at: ${m.skills || '—'} | usage: ${usageText(m.provider, u)} | ${state}`;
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

  private async runMember(slot: Slot, member: CrewMember, prompt: string, ctx: RunCtx, extra: { system?: string; crew?: CrewContext }): Promise<RunOutcome> {
    const s = memberSettings(ctx.settings, member);
    const engine = engineFor(member.provider);
    const system = [sharedInstructions(s.cwd, engine), extra.system].filter(Boolean).join('\n\n');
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

  /** Lead events go to the HUD as the main agent; status/results are owned by the orchestrator. */
  private leadHandler(name: string): Handler {
    const hidden = new Set<string>(); // the advisor's raw delegate calls; KEY draws its own DELEGATE entry
    return (e) => {
      if (e.kind === 'tool_start' && e.name === `mcp__${CREW_SERVER}__delegate`) {
        hidden.add(e.id);
        return;
      }
      if (e.kind === 'tool_end' && hidden.delete(e.id)) return;
      this.log.record(name, e);
      if (e.kind === 'result' || e.kind === 'session') return;
      if (e.kind === 'status' && e.state !== 'waiting' && e.state !== 'running') return;
      this.send(e);
    };
  }

  /** Worker events become a satellite core: ids are namespaced under the delegation. */
  private workerHandler(name: string, dlg: string, files: Set<string>): Handler {
    const ns = (id: string) => `${dlg}/${id}`;
    const agent = (id: string) => (id === ROOT_AGENT ? dlg : ns(id));
    return (e) => {
      this.log.record(name, e);
      switch (e.kind) {
        case 'tool_start':
          if (e.op === 'write' && e.target.kind === 'file') files.add(e.target.key);
          this.send({ ...e, id: ns(e.id), agentId: agent(e.agentId) });
          return;
        case 'tool_end':
          this.send({ ...e, id: ns(e.id) });
          return;
        case 'agent_spawn':
          this.send({ ...e, id: ns(e.id), parentId: agent(e.parentId) });
          return;
        case 'text':
        case 'thinking':
          this.send({ ...e, agentId: agent(e.agentId) });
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

    while (member && !signal.aborted && !this.stopping) {
      tried.add(member.id);
      const name = memberName(s, member);
      const dlg = `dlg-${++this.seq}`;
      const files = new Set<string>();
      this.send({ kind: 'tool_start', id: dlg, agentId: ROOT_AGENT, name: 'Delegate', op: 'spawn', target: { kind: 'agent', key: 'agent', label: name, detail: task }, input: { to: name, task: label } });
      this.send({ kind: 'agent_spawn', id: dlg, parentId: ROOT_AGENT, description: `${name} · ${label}`, subagentType: 'CREW' });
      this.log.add(leadName, 'delegate', `to ${name}: ${task}`);
      const slot = this.slot(member, 'worker');
      slot.handler = this.workerHandler(name, dlg, files);
      const prompt = [
        `You are ${name}, a member of an AI crew in KEY. The crew's advisor (${leadName}) assigned you a task.`,
        this.log.entries.length > 1 ? `\nShared mission log so far:\n${this.log.brief(8000)}` : '',
        `\n## Your task\n${task}`,
        `\nWork in ${s.cwd}. Do the whole task. Finish with a short report: what you did, files you changed, and anything the advisor needs to know.`,
      ].join('\n');
      const onAbort = () => void slot.runner.stop();
      signal.addEventListener('abort', onAbort);
      const out = await this.runMember(slot, member, prompt, ctx, {});
      signal.removeEventListener('abort', onAbort);
      this.send({ kind: 'tool_end', id: dlg, isError: out.status !== 'ok', summary: (out.text || out.error || '').slice(0, 1500) });

      if (out.status === 'ok') {
        this.log.add(name, 'result', out.text);
        return [
          ...notes,
          `Report from ${name}:`,
          out.text || '(no report)',
          files.size ? `\nFiles changed: ${[...files].join(', ')}` : '',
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
      this.log.add(name, 'error', out.error ?? out.status);
      return [...notes, `${name} could not finish the task: ${out.status === 'stopped' ? 'stopped by the user' : out.error}`].join('\n');
    }
    return [...notes, 'No crew member is available to take this task (all out of usage or not set up). Do it yourself or tell the user.'].join('\n');
  }

  async runTask(prompt: string, s: AppSettings): Promise<void> {
    if (this.busy) {
      this.send({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
      return;
    }
    this.busy = true;
    this.stopping = false;
    this.settings = s;
    const t0 = Date.now();
    const ctx: RunCtx = { settings: s, leadId: '', apiCost: 0, inTok: 0, outTok: 0 };
    this.send({ kind: 'status', state: 'running' });
    this.log.add('USER', 'user', prompt);
    if (s.crewMode === 'advisor') await this.crewServer.start();

    const usable = this.usable(s);
    const tried = new Set<string>();
    let lead = pickMember(s.crew, usable, { preferId: s.advisorId });
    let handoff: { from: string; reason: string } | undefined;
    let out: RunOutcome | null = null;

    try {
      if (!lead) {
        const why = s.crew.some((m) => m.enabled)
          ? 'Every crew member is out of usage or not set up. Open CONFIG to add a connection or another model.'
          : 'Your crew is empty. Open CONFIG and add at least one model.';
        this.send({ kind: 'error', message: why });
        this.send({ kind: 'status', state: 'error', note: 'No model available' });
        return;
      }
      while (lead) {
        tried.add(lead.id);
        ctx.leadId = lead.id;
        this.activeLead = lead.id;
        const name = memberName(s, lead);
        const slot = this.slot(lead, 'lead');
        slot.handler = this.leadHandler(name);
        const crewCtx: CrewContext | undefined =
          s.crewMode === 'advisor'
            ? {
                roster: () => this.roster(s),
                delegate: (id, task, title, signal) => this.delegate(ctx, id, task, title, signal),
                missionLog: (n) => this.log.full(n),
              }
            : undefined;
        out = await this.runMember(slot, lead, this.joinPrompt(prompt, lead, s, handoff), ctx, {
          system: crewCtx ? this.advisorBrief(s) : undefined,
          crew: crewCtx,
        });
        this.lastLeadId = lead.id;
        if (out.status === 'failed' && (out.failure === 'exhausted' || out.failure === 'unavailable') && s.failover && !this.stopping) {
          this.usage.markOut(lead.provider, out.failure, out.error ?? '');
          const next = pickMember(s.crew, usable, { skip: tried });
          if (next) {
            const reason = out.failure === 'exhausted' ? 'out of usage' : 'unreachable';
            this.send({ kind: 'notice', message: `${name}: ${(out.error ?? '').split('\n')[0].slice(0, 140)}` });
            this.send({ kind: 'handoff', from: name, to: memberName(s, next), reason });
            this.log.add('KEY', 'handoff', `${name} is ${reason}; ${memberName(s, next)} takes over.`);
            handoff = { from: name, reason };
            lead = next;
            continue;
          }
        }
        break;
      }

      if (!out) return;
      if (out.status === 'ok') {
        this.log.add(memberName(s, s.crew.find((m) => m.id === ctx.leadId)!), 'result', out.text);
        this.send({
          kind: 'result',
          success: true,
          text: out.text,
          costUsd: ctx.apiCost,
          durationMs: Date.now() - t0,
          turns: out.turns,
          inputTokens: ctx.inTok,
          outputTokens: ctx.outTok,
        });
        this.send({ kind: 'status', state: 'idle' });
      } else if (out.status === 'stopped') {
        this.send({ kind: 'status', state: 'idle', note: 'Stopped' });
      } else {
        const msg = out.error ?? 'The task failed.';
        this.send({ kind: 'error', message: msg });
        this.send({ kind: 'result', success: false, text: '', costUsd: ctx.apiCost, durationMs: Date.now() - t0, turns: out.turns, inputTokens: ctx.inTok, outputTokens: ctx.outTok });
        this.send({ kind: 'status', state: 'error', note: msg.split('\n')[0].slice(0, 80) });
      }
    } finally {
      this.busy = false;
      this.activeLead = null;
      this.emitCrew(s);
    }
  }
}

export type { ProviderId };
