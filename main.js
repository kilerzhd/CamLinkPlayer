const {
  app,
  BrowserWindow,
  ipcMain,
  powerSaveBlocker,
  session,
  clipboard,
  nativeImage,
  shell
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { autoUpdater } = require('electron-updater');

// --- Ultra-Low Latency Chromium Pipeline Switches (must run before app.whenReady) ---
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-accelerated-video-decode');
app.commandLine.appendSwitch('enable-accelerated-mjpeg-decode');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch(
  'enable-features',
  'LowDelayVideoRenderingOnLiveStream,CanvasOopRasterization'
);

// Elevate main process scheduling priority to avoid USB/Audio jitter under load
try {
  os.setPriority(process.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
} catch (_) {
  // Ignore if OS restricts priority elevation
}

// Configure autoUpdater
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

let mainWindow;

function getCapturesDir() {
  const picturesDir = app.getPath('pictures');
  const capturesDir = path.join(picturesDir, 'CamLink Captures');
  if (!fs.existsSync(capturesDir)) {
    fs.mkdirSync(capturesDir, { recursive: true });
  }
  return capturesDir;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 640,
    minHeight: 360,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    title: 'CamLink Player',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');

  // Elevate renderer OS process priority once spawned for consistent frame pacing
  mainWindow.webContents.on('did-finish-load', () => {
    try {
      const rendererPid = mainWindow.webContents.getOSProcessId();
      if (rendererPid) {
        os.setPriority(rendererPid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
      }
    } catch (_) {
      // Ignore if unsupported
    }
  });

  mainWindow.on('enter-full-screen', () => {
    mainWindow.webContents.send('fullscreen-state', true);
  });

  mainWindow.on('leave-full-screen', () => {
    mainWindow.webContents.send('fullscreen-state', false);
  });

  // Auto-updater events
  autoUpdater.on('checking-for-update', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'checking');
    }
  });

  autoUpdater.on('update-available', (info) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'available', info);
    }
  });

  autoUpdater.on('update-not-available', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'not-available');
    }
  });

  autoUpdater.on('error', (err) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'error', err.message);
    }
  });

  autoUpdater.on('download-progress', (progressObj) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'downloading', progressObj.percent);
    }
  });

  autoUpdater.on('update-downloaded', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', 'downloaded');
    }
  });
}

// Register IPC handlers once
ipcMain.on('toggle-fullscreen', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
});

ipcMain.on('exit-fullscreen', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setFullScreen(false);
});

ipcMain.handle('toggle-always-on-top', (_event, forceState) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const next = typeof forceState === 'boolean' ? forceState : !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next, 'screen-saver');
  return next;
});

ipcMain.handle('get-app-info', () => ({
  version: app.getVersion(),
  isFullScreen: mainWindow && !mainWindow.isDestroyed() ? mainWindow.isFullScreen() : false,
  isAlwaysOnTop: mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : false
}));

ipcMain.handle('save-screenshot', async (_event, dataUrl) => {
  try {
    const base64Data = dataUrl.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    const capturesDir = getCapturesDir();

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const filename = `CamLink_${stamp}.png`;
    const filePath = path.join(capturesDir, filename);

    await fs.promises.writeFile(filePath, buffer);

    // Also copy to clipboard for instant paste in Discord / apps
    const img = nativeImage.createFromBuffer(buffer);
    if (!img.isEmpty()) {
      clipboard.writeImage(img);
    }

    return { ok: true, filename, filePath, capturesDir };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.on('open-captures-folder', () => {
  shell.openPath(getCapturesDir());
});

ipcMain.on('check-for-update', () => {
  autoUpdater.checkForUpdatesAndNotify();
});

ipcMain.on('download-update', () => {
  autoUpdater.downloadUpdate();
});

ipcMain.on('install-update', () => {
  autoUpdater.quitAndInstall();
});

app.whenReady().then(() => {
  // Automatically approve local media permissions to avoid UVC double-open delays
  if (session && session.defaultSession) {
    session.defaultSession.setPermissionCheckHandler(() => true);
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(true);
    });
  }

  // Prevent OS display sleep & app suspension during controller gameplay
  const id = powerSaveBlocker.start('prevent-display-sleep');
  console.log(`Power save blocker started with ID: ${id}`);

  createWindow();

  // Check for updates after startup settles
  setTimeout(() => {
    autoUpdater.checkForUpdatesAndNotify();
  }, 4000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
