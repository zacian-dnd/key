// The Electron shell around the KEY engine (src/main/core.ts). The native
// macOS app runs the same engine through src/engine/sidecar.ts instead.
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setHost } from './host';
import { createCore } from './core';
import { checkForUpdate } from './updates';
import { fixPathFromLoginShell } from './shellEnv';

const here = path.dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;

fixPathFromLoginShell();
// before anything asks for userData, so every file lives in the same folder
app.setName('KEY');

setHost({
  userData: app.getPath('userData'),
  version: app.getVersion(),
  asar: app.isPackaged,
  verbose: !app.isPackaged,
  encryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (stored) => safeStorage.decryptString(Buffer.from(stored, 'base64')),
});

const core = createCore({
  toUi: (e) => {
    if (win && !win.isDestroyed()) win.webContents.send('key:event', e);
  },
  pick: async (req) => {
    if (!win) return null;
    const props: ('openDirectory' | 'openFile' | 'createDirectory' | 'multiSelections')[] =
      req.kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'];
    if (req.multiple) props.push('multiSelections');
    const r = await dialog.showOpenDialog(win, {
      title: req.title,
      defaultPath: req.defaultPath,
      properties: props,
      ...(req.extensions ? { filters: [{ name: 'Files', extensions: req.extensions }] } : {}),
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths;
  },
  reveal: (file) => shell.showItemInFolder(file),
  openFolder: (dir) => void shell.openPath(dir),
  remoteAssets: path.join(here, '../renderer'),
});

for (const [name, fn] of Object.entries(core.handlers)) ipcMain.handle('key:' + name, (_e, ...args) => fn(...args));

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
  win.webContents.on('did-finish-load', () => {
    core.ready();
    // a newer release on GitHub? show an UPDATE button (never in dev builds)
    if (app.isPackaged)
      void checkForUpdate(app.getVersion()).then((u) => {
        if (u) core.send({ kind: 'update', version: u.version, url: u.url });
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

app.whenReady().then(() => {
  createWindow();
  core.startRemoteIfEnabled();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  void core.shutdown();
  if (process.platform !== 'darwin') app.quit();
});
