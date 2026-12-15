// The KEY engine without a window: every KeyApi call as a plain handler, the
// event stream, the mission recorder and Phone Link. The Electron app and the
// headless sidecar (spoken to by the native macOS app over stdio) both sit on
// top of this, so there is one implementation of every behaviour.
import fs from 'node:fs';
import path from 'node:path';
import { Orchestrator } from './orchestrator';
import { addProject, addProjects, loadSettings, missionPrefsOf, removeProject, saveMissionPrefs, saveSettings, selectProject, toPublic } from './settings';
import { MissionRecorder } from './replay';
import { initRepo } from './checkpoints';
import { StatsStore } from './stats';
import { checkClaudeLogin, listLocalModels } from './providers';
import { chatgptLogin, checkChatgptLogin } from './codex';
import { host } from './host';
import { type AppSettings, type HudEvent, type PermissionDecision, type RemoteInfo } from '../shared/events';
import { newPairingKey, RemoteServer, remoteUrls, sendNtfy } from './remote';
import { inputSummary } from '../shared/format';
import { sanitizeCrew } from '../shared/crew';
import { findSkillDirs } from './skills';
import { pastRequests, scanForeignProjects } from './port';
import type { PortRequest, PortResult } from '../shared/skills';
import { DemoRunner } from '../shared/demo';

export interface PickRequest {
  title: string;
  kind: 'folder' | 'file';
  multiple?: boolean;
  /** file extensions without the dot */
  extensions?: string[];
  defaultPath?: string;
}

export interface CoreHooks {
  /** Deliver an event to the desktop UI. (The core relays to phones and records replays itself.) */
  toUi(e: HudEvent): void;
  /** Ask the person for folders or files. null = cancelled. */
  pick(req: PickRequest): Promise<string[] | null>;
  /** Show a file in Finder / Explorer. */
  reveal(file: string): void;
  /** Open a folder in Finder / Explorer. */
  openFolder(dir: string): void;
  /** Built phone-remote assets (remote.html and friends). */
  remoteAssets: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Handler = (...args: any[]) => unknown;

const PROVIDER_IDS = ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'];

export function createCore(hooks: CoreHooks) {
  const userData = host().userData;
  // set once the Phone Link server exists (send() can run before that)
  let remoteRef: RemoteServer | null = null;
  // mission replay: every event of a mission, with timing
  const recorder = new MissionRecorder(path.join(userData, 'replays'));

  function send(e: HudEvent): void {
    recorder.push(e);
    hooks.toUi(e);
    remoteRef?.relay(e);
    if (e.kind === 'status') remoteRef?.broadcastState(e.state === 'running' || e.state === 'waiting');
    alert(e);
  }

  // ------------------------------------------------------------ phone alerts (optional, ntfy.sh)

  function alert(e: HudEvent): void {
    const s = loadSettings();
    if (!s.ntfyTopic) return;
    const click = s.remoteEnabled ? remoteUrls(s.remotePort, '')[0]?.url.replace(/#k=$/, '') : undefined;
    const fire = (title: string, msg: string, priority: number, tags: string) =>
      void sendNtfy(s.ntfyTopic, title, msg, { priority, tags, click }).catch(() => {});
    if (e.kind === 'permission_request') {
      const what = inputSummary(e.toolName, e.input).replace(/\s+/g, ' ').slice(0, 70);
      fire('KEY needs your approval', `${e.toolName}${what ? ': ' + what : ''}`, 4, 'warning');
    } else if (e.kind === 'result') {
      fire(e.success ? 'Mission complete' : 'Mission failed', e.success ? 'Open KEY to read the report.' : 'Open KEY for details.', 3, e.success ? 'white_check_mark' : 'x');
    } else if (e.kind === 'handoff') {
      fire('Crew handoff', `${e.from} is ${e.reason}; ${e.to} took over.`, 2, 'arrows_counterclockwise');
    }
  }

  const crew = new Orchestrator(send, {
    dataDir: userData,
    savePrefs: (projectId, patch) => void saveMissionPrefs(projectId, patch),
  });

  /** One way in for every task, from the desktop or the phone. */
  function startTask(prompt: string, source: 'desktop' | 'phone'): void {
    if (crew.running || demo) {
      send({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
      return;
    }
    const s = loadSettings();
    if (!s.activeProjectId) {
      send({ kind: 'error', message: 'No project yet. Add a project folder first.' });
      return;
    }
    recorder.start(s.activeProjectId, prompt.split('\n')[0].slice(0, 120));
    send({ kind: 'operator', text: prompt, source });
    // Don't await: events stream back to the UI.
    void crew.runTask(prompt, s).then((status) => {
      const summary = recorder.finish(status);
      if (summary) send({ kind: 'notice', message: `Mission recorded for replay (${Math.round(summary.durationMs / 1000)}s, ${summary.events} events).` });
    });
  }

  // A scripted mission that drives the UI without any provider set up. It
  // talks to the desktop only: nothing is recorded or sent to phones.
  let demo: DemoRunner | null = null;
  const DEMO_TASK = 'Add a dark mode toggle to the settings page and make sure the tests pass.';

  function answer(requestId: string, d: PermissionDecision): void {
    if (demo) {
      demo.respond(requestId, d);
      hooks.toUi({ kind: 'permission_cancelled', requestId });
      return;
    }
    crew.respondPermission(requestId, d);
    // close the prompt on every other screen (desktop or phone)
    send({ kind: 'permission_cancelled', requestId });
  }

  /** APPLY from the desktop or the phone. */
  async function applyActiveMission(): Promise<{ ok: boolean; message: string }> {
    if (crew.running) return { ok: false, message: 'Wait for the crew to finish first.' };
    const s = loadSettings();
    const r = await crew.missions.apply(s.activeProjectId);
    if (r.ok && s.mission.syncInstructions) crew.syncInstructionsNow(s);
    return r;
  }

  function switched(s: AppSettings) {
    crew.setProject(s.activeProjectId);
    crew.emitCrew(s);
    void crew.refreshUsage(s);
    return toPublic(s);
  }

  // ------------------------------------------------------------ Phone Link

  const remote: RemoteServer = new RemoteServer(hooks.remoteAssets, {
    runTask: (prompt) => startTask(prompt, 'phone'),
    stop: () => void crew.stop(),
    respond: answer,
    selectProject: async (id) => {
      switched(selectProject(id));
      send({ kind: 'project', activeProjectId: id });
    },
    newSession: () => {
      crew.newSession();
      remote.clearHistory();
      send({ kind: 'notice', message: 'New session started from the phone' });
    },
    refreshUsage: () => void crew.refreshUsage(loadSettings()),
    applyMission: () => applyActiveMission(),
    discardMission: () => crew.missions.discard(loadSettings().activeProjectId),
    state: () => {
      const s = loadSettings();
      return { projects: s.projects.map((p) => ({ id: p.id, name: p.name, cwd: p.cwd })), activeProjectId: s.activeProjectId, running: crew.running };
    },
    onClients: (n) => hooks.toUi({ kind: 'remote', clients: n }),
  });
  remoteRef = remote;

  function remoteInfo(error?: string): RemoteInfo {
    const s = loadSettings();
    return {
      enabled: remote.running,
      port: s.remotePort,
      urls: remote.running ? remoteUrls(s.remotePort, s.remoteToken) : [],
      clients: remote.clientCount,
      ntfyTopic: s.ntfyTopic,
      ...(error ? { error } : {}),
    };
  }

  async function startRemote(): Promise<RemoteInfo> {
    let s = loadSettings();
    if (!s.remoteToken) s = saveSettings({ remoteToken: newPairingKey() });
    try {
      await remote.start(s.remotePort, s.remoteToken);
      saveSettings({ remoteEnabled: true });
      return remoteInfo();
    } catch (e) {
      const msg = e instanceof Error && /EADDRINUSE/.test(e.message) ? `Port ${s.remotePort} is already in use by another app.` : String(e instanceof Error ? e.message : e);
      return remoteInfo(msg);
    }
  }

  // ------------------------------------------------------------ skills helpers

  const skillErr = (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  /** Only folders that really hold a skill can be revealed or copied. */
  const isSkillDir = (dir: unknown): dir is string => typeof dir === 'string' && path.isAbsolute(dir) && findSkillDirs(dir, 0).length === 1;

  async function importSkillPaths(paths: string[]): Promise<{ imported: string[]; errors: string[] }> {
    const imported: string[] = [];
    const errors: string[] = [];
    for (const f of paths) {
      const x = await crew.skills.importPath(String(f));
      imported.push(...x.imported.map((s) => s.name));
      errors.push(...x.errors);
    }
    return { imported, errors };
  }

  const portExclude = () => [path.join(userData, 'worktrees'), userData];

  // ------------------------------------------------------------ the API

  const handlers: Record<string, Handler> = {
    getSettings: () => toPublic(loadSettings()),

    saveSettings: (patch: Partial<AppSettings>) => {
      patch = patch ?? {};
      const clean: Partial<AppSettings> = {};
      for (const k of ['apiKey', 'openaiKey', 'deepseekKey', 'localToken'] as const) if (typeof patch[k] === 'string') clean[k] = patch[k]!.trim();
      for (const k of ['model', 'deepseekModel', 'localBaseUrl', 'localModel'] as const)
        if (typeof patch[k] === 'string' && patch[k]!.trim()) clean[k] = patch[k]!.trim();
      if (typeof patch.openaiModel === 'string') clean.openaiModel = patch.openaiModel.trim(); // empty = Codex default
      if (patch.provider && PROVIDER_IDS.includes(patch.provider)) clean.provider = patch.provider;
      if (patch.crew !== undefined) {
        const c = sanitizeCrew(patch.crew, PROVIDER_IDS);
        if (c.length) clean.crew = c;
      }
      if (typeof patch.advisorId === 'string') clean.advisorId = patch.advisorId;
      if (patch.crewMode === 'single' || patch.crewMode === 'advisor' || patch.crewMode === 'routed') clean.crewMode = patch.crewMode;
      if (patch.mission && typeof patch.mission === 'object') {
        const cur = loadSettings().mission;
        // the sync hash is KEY's own bookkeeping
        clean.mission = missionPrefsOf({ ...cur, ...patch.mission, instructionsHash: cur.instructionsHash });
      }
      if (typeof patch.failover === 'boolean') clean.failover = patch.failover;
      if (patch.permissionMode && ['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(patch.permissionMode))
        clean.permissionMode = patch.permissionMode;
      if (typeof patch.cwd === 'string' && patch.cwd) {
        clean.cwd = patch.cwd;
        crew.newSession(); // a different folder starts a fresh mission
      }
      if (typeof patch.voice === 'boolean') clean.voice = patch.voice;
      const next = saveSettings(clean);
      if (next.crew.length && !next.crew.some((m) => m.id === next.advisorId)) next.advisorId = next.crew[0].id;
      crew.emitCrew(next);
      if (clean.crew || clean.apiKey || clean.openaiKey || clean.deepseekKey) void crew.refreshUsage(next);
      return toPublic(next);
    },

    chooseFolder: async () => {
      const r = await hooks.pick({ title: 'Choose the project folder KEY should work in', kind: 'folder', defaultPath: loadSettings().cwd });
      return r?.[0] ?? null;
    },

    runTask: (prompt: string) => {
      if (typeof prompt !== 'string' || !prompt.trim()) return;
      startTask(prompt.trim(), 'desktop');
    },
    stop: () => (demo ? demo.stop() : crew.stop()),
    startDemo: () => {
      if (crew.running || demo) return false;
      const d = new DemoRunner((e) => hooks.toUi(e));
      demo = d;
      hooks.toUi({ kind: 'operator', text: DEMO_TASK, source: 'desktop' });
      void d.run(DEMO_TASK).finally(() => {
        if (demo === d) demo = null;
      });
      return true;
    },
    newSession: () => crew.newSession(),
    respondPermission: (requestId: string, decision: PermissionDecision) => answer(String(requestId), decision),

    selectProject: (id: string) => {
      if (crew.running) {
        send({ kind: 'error', message: 'Finish or stop the current mission before switching projects.' });
        return toPublic(loadSettings());
      }
      return switched(selectProject(String(id)));
    },
    addProject: async (cwd?: string) => {
      if (crew.running) {
        send({ kind: 'error', message: 'Finish or stop the current mission before adding a project.' });
        return null;
      }
      let dir = typeof cwd === 'string' && cwd ? cwd : '';
      if (!dir) dir = (await hooks.pick({ title: 'Choose a project folder', kind: 'folder' }))?.[0] ?? '';
      return dir ? switched(addProject(dir)) : null;
    },
    removeProject: (id: string) => {
      if (crew.running) return toPublic(loadSettings());
      crew.prior.remove(String(id));
      return switched(removeProject(String(id)));
    },
    refreshUsage: () => {
      crew.usage.resetMarks();
      return crew.refreshUsage(loadSettings());
    },
    listLocalModels: (baseUrl: string, token?: string) =>
      listLocalModels(String(baseUrl ?? ''), typeof token === 'string' && token ? token : loadSettings().localToken || undefined),
    checkClaudeLogin: () => checkClaudeLogin(loadSettings()),
    checkChatgptLogin: () => checkChatgptLogin(),
    chatgptLogin: () => chatgptLogin(send),

    // ---- Phone Link
    getRemoteInfo: () => remoteInfo(),
    setRemote: async (enabled: boolean) => {
      if (enabled) return startRemote();
      await remote.stop();
      saveSettings({ remoteEnabled: false });
      return remoteInfo();
    },
    resetRemoteKey: () => {
      const s = saveSettings({ remoteToken: newPairingKey() });
      if (remote.running) remote.rotate(s.remoteToken);
      return remoteInfo();
    },
    setNtfyTopic: (topic: string) => {
      const t = String(topic ?? '').trim();
      if (t && !/^[\w-]{6,64}$/.test(t)) return remoteInfo('Topic: 6–64 letters, numbers, - or _.');
      saveSettings({ ntfyTopic: t });
      return remoteInfo();
    },
    testNtfy: async () => {
      const s = loadSettings();
      if (!s.ntfyTopic) return { ok: false, error: 'Set a topic first.' };
      try {
        await sendNtfy(s.ntfyTopic, 'KEY', 'Phone alerts are working.', { tags: 'rocket' });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },

    // ---- missions, replay, track record
    getMission: () => crew.missions.get(loadSettings().activeProjectId),
    applyMission: () => applyActiveMission(),
    discardMission: async () => {
      if (crew.running) return;
      await crew.missions.discard(loadSettings().activeProjectId);
    },
    rollbackMission: async (sha: string) => {
      if (crew.running) {
        send({ kind: 'error', message: 'Stop the crew before rolling back.' });
        return;
      }
      try {
        await crew.missions.rollback(loadSettings().activeProjectId, String(sha));
        send({ kind: 'notice', message: `Rolled the mission back to ${String(sha).slice(0, 7)}.` });
      } catch (e) {
        send({ kind: 'error', message: `Rollback failed: ${e instanceof Error ? e.message : e}` });
      }
    },
    initGit: async () => {
      const s = loadSettings();
      if (!s.cwd) return { ok: false, message: 'No project folder.' };
      try {
        await initRepo(s.cwd);
        return { ok: true, message: 'Checkpoints are on: this folder is now a git repository.' };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    },
    listReplays: () => recorder.list(loadSettings().activeProjectId),
    loadReplay: (id: string) => recorder.load(loadSettings().activeProjectId, String(id)),
    syncInstructionsNow: (prefer?: string) => crew.syncInstructionsNow(loadSettings(), typeof prefer === 'string' && prefer ? prefer : undefined),
    missionDiff: async () => (await crew.missions.diff(loadSettings().activeProjectId)?.catch(() => null)) ?? null,
    checkpointDiff: async (sha: string) => (await crew.missions.commitDiff(loadSettings().activeProjectId, String(sha))?.catch(() => null)) ?? null,
    memberStats: (provider: string, model: string) => crew.stats.all(StatsStore.key(String(provider), String(model))),

    // ---- skills
    listSkills: () => {
      const s = loadSettings();
      return crew.skills.all(s.skillsOff, s.cwd);
    },
    readSkill: (name: string) => {
      try {
        return crew.skills.read(String(name));
      } catch {
        return null;
      }
    },
    saveSkill: (p: { name?: string; description?: string; body?: string; raw?: string; previous?: string }) => {
      try {
        const skill =
          typeof p?.raw === 'string' && p.previous
            ? crew.skills.saveRaw(String(p.previous), p.raw)
            : crew.skills.save(String(p?.name ?? ''), String(p?.description ?? ''), String(p?.body ?? ''), p?.previous ? String(p.previous) : undefined);
        if (p?.previous && p.previous !== skill.name) {
          const off = loadSettings().skillsOff;
          if (off.includes(p.previous)) saveSettings({ skillsOff: off.map((n) => (n === p.previous ? skill.name : n)) });
        }
        return { ok: true, skill };
      } catch (e) {
        return skillErr(e);
      }
    },
    deleteSkill: (name: string) => {
      crew.skills.remove(String(name));
      const off = loadSettings().skillsOff;
      if (off.includes(name)) saveSettings({ skillsOff: off.filter((n) => n !== name) });
    },
    setSkillEnabled: (name: string, enabled: boolean) => {
      const off = loadSettings().skillsOff.filter((n) => n !== name);
      if (!enabled) off.push(String(name));
      return toPublic(saveSettings({ skillsOff: off }));
    },
    importSkills: async (kind: 'folder' | 'file') => {
      const paths = await hooks.pick(
        kind === 'file'
          ? { title: 'Choose a skill archive (.zip or .skill)', kind: 'file', multiple: true, extensions: ['zip', 'skill'] }
          : { title: 'Choose a skill folder (with SKILL.md), or a folder of skills', kind: 'folder', multiple: true },
      );
      if (!paths?.length) return null;
      return importSkillPaths(paths);
    },
    copySkillToLibrary: (dir: string) => {
      if (!isSkillDir(dir) || path.resolve(dir).startsWith(crew.skills.dir)) return { ok: false, error: 'Not a skill folder.' };
      try {
        crew.skills.importDir(dir);
        return { ok: true };
      } catch (e) {
        return skillErr(e);
      }
    },
    showSkill: (dir: string) => {
      if (isSkillDir(dir)) hooks.reveal(path.join(dir, 'SKILL.md'));
      else if (!dir) {
        // '' = the library folder itself
        fs.mkdirSync(crew.skills.dir, { recursive: true });
        hooks.openFolder(crew.skills.dir);
      }
    },

    // ---- port projects from other tools
    scanForeignProjects: () => {
      const s = loadSettings();
      const projects = scanForeignProjects({ known: s.projects.map((p) => p.cwd), exclude: portExclude() });
      const lib = new Set(crew.skills.list().map((x) => x.name));
      // only the user's own skill folders (project ones travel with their project)
      const skills = crew.skills.all([], null).filter((x) => x.source !== 'key' && !lib.has(x.name));
      return { projects, skills };
    },
    portProjects: async (req: PortRequest): Promise<PortResult> => {
      const res: PortResult = { added: 0, skipped: 0, skills: 0, history: 0, errors: [] };
      if (crew.running) {
        res.errors.push('Finish or stop the current mission first.');
        return res;
      }
      // re-scan: only folders the scan really found can be added
      const s0 = loadSettings();
      const found = new Map(scanForeignProjects({ known: s0.projects.map((p) => p.cwd), exclude: portExclude() }).map((p) => [p.path, p]));
      const want = (Array.isArray(req?.paths) ? req.paths : []).map(String).filter((p) => found.has(p));
      res.skipped = (req?.paths?.length ?? 0) - want.length;
      const { settings, ids, added } = addProjects(want.map((p) => ({ cwd: p, lastUsed: found.get(p)!.lastUsed })));
      res.added = added;
      if (req?.history) {
        for (const p of want) {
          const id = ids.get(p);
          if (!id) continue;
          try {
            const reqs = pastRequests(p);
            if (reqs.length) {
              crew.prior.set(id, reqs);
              res.history += reqs.length;
            }
          } catch (e) {
            res.errors.push(`${path.basename(p)}: ${e instanceof Error ? e.message : e}`);
          }
        }
      }
      const validSkills = new Set(crew.skills.all([], null).filter((x) => x.source !== 'key').map((x) => x.dir));
      for (const dir of Array.isArray(req?.skills) ? req.skills : []) {
        if (!validSkills.has(dir)) continue;
        try {
          crew.skills.importDir(dir);
          res.skills++;
        } catch (e) {
          res.errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      switched(settings);
      send({ kind: 'notice', message: `Ported ${res.added} project${res.added === 1 ? '' : 's'}${res.skills ? ` and ${res.skills} skill${res.skills === 1 ? '' : 's'}` : ''} into KEY.` });
      return res;
    },
  };

  crew.setProject(loadSettings().activeProjectId);

  return {
    handlers,
    send,
    /** The UI is up: read usage, start Phone Link if it was on. */
    ready(): void {
      void crew.refreshUsage(loadSettings());
    },
    startRemoteIfEnabled(): void {
      if (loadSettings().remoteEnabled) void startRemote();
    },
    async shutdown(): Promise<void> {
      await crew.stop();
      await remote.stop();
    },
  };
}

export type Core = ReturnType<typeof createCore>;
