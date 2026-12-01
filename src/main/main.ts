import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Orchestrator } from './orchestrator';
import { addProject, loadSettings, removeProject, saveSettings, selectProject, toPublic } from './settings';
import { fixPathFromLoginShell } from './shellEnv';
import { checkClaudeLogin, listLocalModels } from './providers';
import { chatgptLogin, checkChatgptLogin } from './codex';
import { type AppSettings, type HudEvent, type PermissionDecision } from '../shared/events';
import { sanitizeCrew } from '../shared/crew';

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

fixPathFromLoginShell();

function send(e: HudEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('key:event', e);
}

const PROVIDER_IDS = ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'];
const crew = new Orchestrator(send);
crew.setProject(loadSettings().activeProjectId);

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#02060b',
    title: 'KEY',
    show: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? {} : { titleBarOverlay: { color: '#02060b', symbolColor: '#5fe9ff', height: 36 } }),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.on('did-finish-load', () => void crew.refreshUsage(loadSettings()));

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
  if (patch.crewMode === 'single' || patch.crewMode === 'advisor') clean.crewMode = patch.crewMode;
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
  const s = loadSettings();
  if (!s.activeProjectId) {
    send({ kind: 'error', message: 'Your galaxy is empty. Add a star system (a project folder) first: GALAXY → + NEW STAR SYSTEM.' });
    return;
  }
  // Don't await: events stream back over 'key:event'.
  void crew.runTask(prompt.trim(), s);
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
ipcMain.handle('key:respondPermission', (_e, requestId: string, decision: PermissionDecision) =>
  crew.respondPermission(requestId, decision),
);

app.setName('KEY');
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  void crew.stop();
  if (process.platform !== 'darwin') app.quit();
});
