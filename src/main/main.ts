import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRunner } from './agent';
import { loadSettings, saveSettings, toPublic } from './settings';
import { fixPathFromLoginShell } from './shellEnv';
import { checkClaudeLogin, listLocalModels } from './providers';
import { chatgptLogin, checkChatgptLogin, CodexRunner } from './codex';
import { engineFor, type AppSettings, type HudEvent, type PermissionDecision } from '../shared/events';

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

fixPathFromLoginShell();

function send(e: HudEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('key:event', e);
}

const runner = new AgentRunner(send);
const codex = new CodexRunner(send);
const busy = () => runner.running || codex.running;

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
  if (patch.provider && ['anthropic', 'claude-plan', 'openai', 'chatgpt', 'deepseek', 'local'].includes(patch.provider)) clean.provider = patch.provider;
  if (patch.permissionMode && ['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(patch.permissionMode))
    clean.permissionMode = patch.permissionMode;
  if (typeof patch.cwd === 'string' && patch.cwd) {
    clean.cwd = patch.cwd;
    runner.newSession(); // a different folder starts a fresh conversation
    codex.newSession();
  }
  if (typeof patch.voice === 'boolean') clean.voice = patch.voice;
  return toPublic(saveSettings(clean));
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
  if (busy()) {
    send({ kind: 'error', message: 'A task is already running. Stop it first or wait for it to finish.' });
    return;
  }
  const s = loadSettings();
  // Don't await: events stream back over 'key:event'.
  if (engineFor(s.provider) === 'codex') void codex.run(prompt.trim(), s);
  else void runner.run(prompt.trim(), s);
});
ipcMain.handle('key:stop', () => Promise.all([runner.stop(), codex.stop()]));
ipcMain.handle('key:newSession', () => {
  runner.newSession();
  codex.newSession();
});
ipcMain.handle('key:listLocalModels', (_e, baseUrl: string, token?: string) =>
  listLocalModels(String(baseUrl ?? ''), typeof token === 'string' && token ? token : loadSettings().localToken || undefined),
);
ipcMain.handle('key:checkClaudeLogin', () => checkClaudeLogin(loadSettings()));
ipcMain.handle('key:checkChatgptLogin', () => checkChatgptLogin());
ipcMain.handle('key:chatgptLogin', () => chatgptLogin(send));
ipcMain.handle('key:respondPermission', (_e, requestId: string, decision: PermissionDecision) =>
  runner.respondPermission(requestId, decision),
);

app.setName('KEY');
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  void runner.stop();
  void codex.stop();
  if (process.platform !== 'darwin') app.quit();
});
