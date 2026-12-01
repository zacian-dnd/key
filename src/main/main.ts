import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRunner } from './agent';
import { loadSettings, saveSettings, toPublic } from './settings';
import { fixPathFromLoginShell } from './shellEnv';
import type { AppSettings, HudEvent, PermissionDecision } from '../shared/events';

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

fixPathFromLoginShell();

function send(e: HudEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('key:event', e);
}

const runner = new AgentRunner(send);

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
  if (typeof patch.apiKey === 'string') clean.apiKey = patch.apiKey.trim();
  if (typeof patch.model === 'string' && patch.model) clean.model = patch.model;
  if (patch.permissionMode && ['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(patch.permissionMode))
    clean.permissionMode = patch.permissionMode;
  if (typeof patch.cwd === 'string' && patch.cwd) {
    clean.cwd = patch.cwd;
    runner.newSession(); // a different folder starts a fresh conversation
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
  // Don't await: events stream back over 'key:event'.
  void runner.run(prompt.trim(), loadSettings());
});
ipcMain.handle('key:stop', () => runner.stop());
ipcMain.handle('key:newSession', () => runner.newSession());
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
  if (process.platform !== 'darwin') app.quit();
});
