// CrewRoster – desktop application (Electron main process).
// Starts the embedded local server on a free loopback port and shows the app in its own window.
'use strict';

const { app, BrowserWindow, shell, session, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { start } = require('../server');

const ROOT = path.join(__dirname, '..');
const ICON = path.join(ROOT, 'build', 'icon.png');

let mainWindow = null;
let serverInfo = null;
let quitting = false;

// Developer/testing override of the profile folder (before the lock, which is per profile)
if (process.env.CREWROSTER_USERDATA) app.setPath('userData', path.resolve(process.env.CREWROSTER_USERDATA));

// One running copy only – two windows writing the same roster file would conflict.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.setAppUserModelId('com.crewroster.app');

function dataDir() {
  return path.join(app.getPath('userData'), 'data');
}

/** Moves a roster created with the earlier browser version (./data) into the app data folder once. */
function migrateLegacyData() {
  const target = dataDir();
  const legacy = path.join(ROOT, 'data');
  try {
    if (!app.isPackaged && fs.existsSync(path.join(legacy, 'vault.json')) && !fs.existsSync(path.join(target, 'vault.json'))) {
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(legacy, target, { recursive: true });
    }
  } catch (e) {
    console.warn('Could not migrate old data folder:', e.message);
  }
}

// ---------------------------------------------------------------- window state

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return { width: 1440, height: 900 };
  }
}

function saveWindowState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- window

function isAppUrl(url) {
  return serverInfo && url.startsWith(serverInfo.url + '/');
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function createWindow() {
  const st = loadWindowState();
  mainWindow = new BrowserWindow({
    x: st.x,
    y: st.y,
    width: st.width || 1440,
    height: st.height || 900,
    minWidth: 980,
    minHeight: 640,
    title: 'CrewRoster',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    backgroundColor: '#0b0f14',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (st.maximized) mainWindow.maximize();

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Remember size and position
  let stateTimer = null;
  const queueStateSave = () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => mainWindow && !mainWindow.isDestroyed() && saveWindowState(mainWindow), 800);
  };
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => mainWindow.on(ev, queueStateSave));

  // Links (SimBrief, OFP PDF, attributions) open in the system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) {
      e.preventDefault();
      openExternal(url);
    }
  });

  // Keyboard: F5 reload, F11 full screen, Ctrl+Shift+I developer tools (development only)
  mainWindow.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5') mainWindow.webContents.reload();
    else if (input.key === 'F11') mainWindow.setFullScreen(!mainWindow.isFullScreen());
    else if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === 'i') mainWindow.webContents.toggleDevTools();
  });

  // The page asks to stay open while changes are unsaved – we save them ourselves on close.
  mainWindow.webContents.on('will-prevent-unload', (e) => e.preventDefault());

  mainWindow.on('close', async (e) => {
    if (process.env.CREWROSTER_DEBUG) console.log('[main] close event');
    saveWindowState(mainWindow);
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    try {
      await Promise.race([
        mainWindow.webContents.executeJavaScript('window.__crewFlush ? window.__crewFlush() : null', true),
        new Promise((r) => setTimeout(r, 4000)),
      ]);
    } catch { /* page not ready */ }
    mainWindow.destroy();
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(serverInfo.url + '/');
}

// ---------------------------------------------------------------- startup

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  // No camera, microphone, notifications etc.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));

  // Exports (CSV/JSON backups) default to the Documents folder
  session.defaultSession.on('will-download', (e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
  });

  migrateLegacyData();
  try {
    // Fixed port: sign-in and the offline copy of the roster are stored per page address.
    serverInfo = await start({ dataDir: dataDir(), port: Number(process.env.CREWROSTER_PORT || 47810), fallbackToFree: true });
  } catch (e) {
    dialog.showErrorBox('CrewRoster', `The app could not start its local data service.\n\n${e.message}`);
    app.quit();
    return;
  }
  createWindow();
});

app.on('window-all-closed', async () => {
  if (serverInfo) await serverInfo.close().catch(() => {});
  app.quit();
});

app.on('activate', () => {
  if (!mainWindow && serverInfo) createWindow();
});
