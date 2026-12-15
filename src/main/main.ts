// The Electron shell around the KEY engine (src/main/core.ts). The native
// macOS app runs the same engine through src/engine/sidecar.ts instead.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron';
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
  core.startRemoteIfEnabled();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  void core.shutdown();
  if (process.platform !== 'darwin') app.quit();
});
