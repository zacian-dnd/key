import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Orchestrator } from './orchestrator';
import { addProject, addProjects, loadSettings, missionPrefsOf, removeProject, saveMissionPrefs, saveSettings, selectProject, toPublic } from './settings';
import { MissionRecorder } from './replay';
import { initRepo } from './checkpoints';
import { StatsStore } from './stats';
import { checkForUpdate } from './updates';
import { fixPathFromLoginShell } from './shellEnv';
import { checkClaudeLogin, listLocalModels } from './providers';
import { chatgptLogin, checkChatgptLogin } from './codex';
import { type AppSettings, type HudEvent, type PermissionDecision, type RemoteInfo } from '../shared/events';
import { newPairingKey, RemoteServer, remoteUrls, sendNtfy } from './remote';
import { inputSummary } from '../renderer/hud/format';
import { sanitizeCrew } from '../shared/crew';
import { findSkillDirs } from './skills';
import { pastRequests, scanForeignProjects } from './port';
import type { PortRequest, PortResult } from '../shared/skills';

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

fixPathFromLoginShell();
// before anything asks for userData, so every file lives in the same folder
app.setName('KEY');

// set once the Phone Link server exists (send() can run before that)
let remoteRef: RemoteServer | null = null;

// mission replay: every event of a mission, with timing
const recorder = new MissionRecorder(path.join(app.getPath('userData'), 'replays'));

function send(e: HudEvent): void {
  recorder.push(e);
  if (win && !win.isDestroyed()) win.webContents.send('key:event', e);
  remoteRef?.relay(e);
  if (e.kind === 'status') remoteRef?.broadcastState(e.state === 'running' || e.state === 'waiting');
  alert(e);
}

// ---------------------------------------------------------------- phone alerts (optional, ntfy.sh)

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

const PROVIDER_IDS = ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'];
const crew = new Orchestrator(send, {
  dataDir: app.getPath('userData'),
  savePrefs: (projectId, patch) => void saveMissionPrefs(projectId, patch),
});

/** One way in for every task, from the desktop or the phone. */
function startTask(prompt: string, source: 'desktop' | 'phone'): void {
  if (crew.running) {
    send({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
    return;
  }
  const s = loadSettings();
  if (!s.activeProjectId) {
    send({ kind: 'error', message: 'No project yet. Add a project folder first (File → Add Project…).' });
    return;
  }
  recorder.start(s.activeProjectId, prompt.split('\n')[0].slice(0, 120));
  send({ kind: 'operator', text: prompt, source });
  // Don't await: events stream back over 'key:event'.
  void crew.runTask(prompt, s).then((status) => {
    const summary = recorder.finish(status);
    if (summary) send({ kind: 'notice', message: `Mission recorded for replay (${Math.round(summary.durationMs / 1000)}s, ${summary.events} events).` });
  });
}

function answer(requestId: string, d: PermissionDecision): void {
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

// ---------------------------------------------------------------- Phone Link

const remote: RemoteServer = new RemoteServer(path.join(here, '../renderer'), {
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
  onClients: (n) => {
    if (win && !win.isDestroyed()) win.webContents.send('key:event', { kind: 'remote', clients: n } satisfies HudEvent);
  },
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

ipcMain.handle('key:getRemoteInfo', () => remoteInfo());
ipcMain.handle('key:setRemote', async (_e, enabled: boolean) => {
  if (enabled) return startRemote();
  await remote.stop();
  saveSettings({ remoteEnabled: false });
  return remoteInfo();
});
ipcMain.handle('key:resetRemoteKey', () => {
  const s = saveSettings({ remoteToken: newPairingKey() });
  if (remote.running) remote.rotate(s.remoteToken);
  return remoteInfo();
});
ipcMain.handle('key:setNtfyTopic', (_e, topic: string) => {
  const t = String(topic ?? '').trim();
  if (t && !/^[\w-]{6,64}$/.test(t)) return remoteInfo('Topic: 6–64 letters, numbers, - or _.');
  saveSettings({ ntfyTopic: t });
  return remoteInfo();
});
ipcMain.handle('key:testNtfy', async () => {
  const s = loadSettings();
  if (!s.ntfyTopic) return { ok: false, error: 'Set a topic first.' };
  try {
    await sendNtfy(s.ntfyTopic, 'KEY', 'Phone alerts are working.', { tags: 'rocket' });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});
crew.setProject(loadSettings().activeProjectId);

const overlaySymbol = () => (nativeTheme.shouldUseDarkColors ? '#ececf0' : '#1d1d1f');

/** The OS accent colour as #rrggbb (macOS and Windows), else null. */
function osAccent(): string | null {
  try {
    const c = systemPreferences.getAccentColor?.();
    return c && /^[0-9a-f]{6}/i.test(c) ? '#' + c.slice(0, 6).toLowerCase() : null;
  } catch {
    return null;
  }
}
ipcMain.handle('key:accentColor', () => osAccent());

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    // transparent so the macOS sidebar can show the vibrancy; the page paints its own content background
    backgroundColor: '#00000000',
    title: 'KEY',
    show: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? { trafficLightPosition: { x: 16, y: 15 }, vibrancy: 'sidebar' as const, visualEffectState: 'active' as const } : {}),
    ...(isWin ? { backgroundMaterial: 'mica' as const, titleBarOverlay: { color: '#00000000', symbolColor: overlaySymbol(), height: 44 } } : {}),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  if (isWin) {
    nativeTheme.on('updated', () => {
      if (win && !win.isDestroyed()) win.setTitleBarOverlay({ color: '#00000000', symbolColor: overlaySymbol(), height: 44 });
    });
  }
  win.webContents.on('did-finish-load', () => {
    void crew.refreshUsage(loadSettings());
    // a newer release on GitHub? show an UPDATE button (never in dev builds)
    if (app.isPackaged)
      void checkForUpdate(app.getVersion()).then((u) => {
        if (u) send({ kind: 'update', version: u.version, url: u.url });
      });
  });

  // Open external links in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(here, '../renderer/index.html'));
}

ipcMain.handle('key:getSettings', () => toPublic(loadSettings()));
ipcMain.handle('key:saveSettings', (_e, patch: Partial<AppSettings>) => {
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
});
ipcMain.handle('key:chooseFolder', async () => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose the project folder KEY should work in',
    defaultPath: loadSettings().cwd,
    properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('key:runTask', (_e, prompt: string) => {
  if (typeof prompt !== 'string' || !prompt.trim()) return;
  startTask(prompt.trim(), 'desktop');
});
ipcMain.handle('key:stop', () => crew.stop());
ipcMain.handle('key:newSession', () => crew.newSession());
function switched(s: AppSettings) {
  crew.setProject(s.activeProjectId);
  crew.emitCrew(s);
  void crew.refreshUsage(s);
  return toPublic(s);
}
ipcMain.handle('key:selectProject', (_e, id: string) => {
  if (crew.running) {
    send({ kind: 'error', message: 'Finish or stop the current mission before switching star systems.' });
    return toPublic(loadSettings());
  }
  return switched(selectProject(String(id)));
});
ipcMain.handle('key:addProject', async (_e, cwd?: string) => {
  if (crew.running) {
    send({ kind: 'error', message: 'Finish or stop the current mission before adding a star system.' });
    return null;
  }
  let dir = typeof cwd === 'string' && cwd ? cwd : '';
  if (!dir && win) {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a project folder for the new star system', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    dir = r.filePaths[0];
  }
  return dir ? switched(addProject(dir)) : null;
});
ipcMain.handle('key:removeProject', (_e, id: string) => {
  if (crew.running) return toPublic(loadSettings());
  crew.prior.remove(String(id));
  return switched(removeProject(String(id)));
});
ipcMain.handle('key:refreshUsage', () => {
  crew.usage.resetMarks();
  return crew.refreshUsage(loadSettings());
});
ipcMain.handle('key:listLocalModels', (_e, baseUrl: string, token?: string) =>
  listLocalModels(String(baseUrl ?? ''), typeof token === 'string' && token ? token : loadSettings().localToken || undefined),
);
ipcMain.handle('key:checkClaudeLogin', () => checkClaudeLogin(loadSettings()));
ipcMain.handle('key:checkChatgptLogin', () => checkChatgptLogin());
ipcMain.handle('key:chatgptLogin', () => chatgptLogin(send));
// ---------------------------------------------------------------- missions, replay, track record

ipcMain.handle('key:getMission', () => crew.missions.get(loadSettings().activeProjectId));
ipcMain.handle('key:applyMission', () => applyActiveMission());
ipcMain.handle('key:discardMission', async () => {
  if (crew.running) return;
  await crew.missions.discard(loadSettings().activeProjectId);
});
ipcMain.handle('key:rollbackMission', async (_e, sha: string) => {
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
});
ipcMain.handle('key:initGit', async () => {
  const s = loadSettings();
  if (!s.cwd) return { ok: false, message: 'No project folder.' };
  try {
    await initRepo(s.cwd);
    return { ok: true, message: 'Checkpoints are on: this folder is now a git repository.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
});
ipcMain.handle('key:listReplays', () => recorder.list(loadSettings().activeProjectId));
ipcMain.handle('key:loadReplay', (_e, id: string) => recorder.load(loadSettings().activeProjectId, String(id)));
ipcMain.handle('key:syncInstructionsNow', (_e, prefer?: string) => {
  const r = crew.syncInstructionsNow(loadSettings(), typeof prefer === 'string' && prefer ? prefer : undefined);
  return r;
});
ipcMain.handle('key:missionDiff', async () => (await crew.missions.diff(loadSettings().activeProjectId)?.catch(() => null)) ?? null);
ipcMain.handle('key:checkpointDiff', async (_e, sha: string) => (await crew.missions.commitDiff(loadSettings().activeProjectId, String(sha))?.catch(() => null)) ?? null);
ipcMain.handle('key:memberStats', (_e, provider: string, model: string) => crew.stats.all(StatsStore.key(String(provider), String(model))));

// ---------------------------------------------------------------- skills

const skillErr = (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
const userData = app.getPath('userData');
/** Only folders that really hold a skill can be revealed or copied. */
const isSkillDir = (dir: unknown): dir is string => typeof dir === 'string' && path.isAbsolute(dir) && findSkillDirs(dir, 0).length === 1;

ipcMain.handle('key:listSkills', () => {
  const s = loadSettings();
  return crew.skills.all(s.skillsOff, s.cwd);
});
ipcMain.handle('key:readSkill', (_e, name: string) => {
  try {
    return crew.skills.read(String(name));
  } catch {
    return null;
  }
});
ipcMain.handle('key:saveSkill', (_e, p: { name?: string; description?: string; body?: string; raw?: string; previous?: string }) => {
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
});
ipcMain.handle('key:deleteSkill', (_e, name: string) => {
  crew.skills.remove(String(name));
  const off = loadSettings().skillsOff;
  if (off.includes(name)) saveSettings({ skillsOff: off.filter((n) => n !== name) });
});
ipcMain.handle('key:setSkillEnabled', (_e, name: string, enabled: boolean) => {
  const off = loadSettings().skillsOff.filter((n) => n !== name);
  if (!enabled) off.push(String(name));
  return toPublic(saveSettings({ skillsOff: off }));
});
ipcMain.handle('key:importSkills', async (_e, kind: 'folder' | 'file') => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, {
    title: kind === 'file' ? 'Choose a skill archive (.zip or .skill)' : 'Choose a skill folder (with SKILL.md), or a folder of skills',
    properties: kind === 'file' ? ['openFile', 'multiSelections'] : ['openDirectory', 'multiSelections'],
    ...(kind === 'file' ? { filters: [{ name: 'Skills', extensions: ['zip', 'skill'] }] } : {}),
  });
  if (r.canceled || !r.filePaths.length) return null;
  const imported: string[] = [];
  const errors: string[] = [];
  for (const f of r.filePaths) {
    const x = await crew.skills.importPath(f);
    imported.push(...x.imported.map((s) => s.name));
    errors.push(...x.errors);
  }
  return { imported, errors };
});
ipcMain.handle('key:copySkillToLibrary', (_e, dir: string) => {
  if (!isSkillDir(dir) || path.resolve(dir).startsWith(crew.skills.dir)) return { ok: false, error: 'Not a skill folder.' };
  try {
    crew.skills.importDir(dir);
    return { ok: true };
  } catch (e) {
    return skillErr(e);
  }
});
ipcMain.handle('key:showSkill', (_e, dir: string) => {
  if (isSkillDir(dir)) shell.showItemInFolder(path.join(dir, 'SKILL.md'));
  else if (!dir) {
    // '' = the library folder itself
    fs.mkdirSync(crew.skills.dir, { recursive: true });
    void shell.openPath(crew.skills.dir);
  }
});

// ---------------------------------------------------------------- port projects from other tools

const portExclude = () => [path.join(userData, 'worktrees'), userData];
ipcMain.handle('key:scanForeignProjects', () => {
  const s = loadSettings();
  const projects = scanForeignProjects({ known: s.projects.map((p) => p.cwd), exclude: portExclude() });
  const lib = new Set(crew.skills.list().map((x) => x.name));
  // only the user's own skill folders (project ones travel with their project)
  const skills = crew.skills.all([], null).filter((x) => x.source !== 'key' && !lib.has(x.name));
  return { projects, skills };
});
ipcMain.handle('key:portProjects', async (_e, req: PortRequest): Promise<PortResult> => {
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
});

ipcMain.handle('key:respondPermission', (_e, requestId: string, decision: PermissionDecision) => answer(requestId, decision));

/** The application menu. Items tell the page what to do; the page calls the same code its buttons do. */
function buildMenu(): void {
  const isMac = process.platform === 'darwin';
  const cmd = (command: string) => () => {
    if (win && !win.isDestroyed()) win.webContents.send('key:menu', command);
  };
  const mod = isMac ? 'Cmd' : 'Ctrl';
  const settingsItem: MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: cmd('settings') };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              settingsItem,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Task', accelerator: 'CmdOrCtrl+N', click: cmd('new-task') },
        { type: 'separator' },
        { label: 'Add Project…', accelerator: 'CmdOrCtrl+O', click: cmd('add-project') },
        { label: 'Import Projects…', click: cmd('import-projects') },
        ...(isMac ? [] : ([{ type: 'separator' }, settingsItem, { type: 'separator' }, { role: 'quit' }] as MenuItemConstructorOptions[])),
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Sidebar', accelerator: isMac ? 'Ctrl+Cmd+S' : 'Ctrl+B', click: cmd('toggle-sidebar') },
        { type: 'separator' },
        { label: 'Show Timeline', accelerator: `${mod}+1`, click: cmd('focus-timeline') },
        { label: 'Show Diff', accelerator: `${mod}+2`, click: cmd('focus-diff') },
        { label: 'Show Transcript', accelerator: `${mod}+3`, click: cmd('focus-transcript') },
        ...(app.isPackaged ? [] : ([{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])),
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Mission',
      submenu: [
        { label: 'Run', accelerator: 'CmdOrCtrl+Return', click: cmd('run') },
        { label: 'Stop', accelerator: 'CmdOrCtrl+.', click: cmd('stop') },
        { type: 'separator' },
        { label: 'Apply', click: cmd('apply') },
        { label: 'Discard', click: cmd('discard') },
        { label: 'Undo All', click: cmd('undo') },
        { type: 'separator' },
        { label: 'Replay…', click: cmd('replay') },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Watch a Demo', click: cmd('demo') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  if (loadSettings().remoteEnabled) void startRemote();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  void crew.stop();
  void remote.stop();
  if (process.platform !== 'darwin') app.quit();
});
