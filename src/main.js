import { app, BrowserWindow, ipcMain, dialog, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import started from 'electron-squirrel-startup';
import { createAi } from './core/ai';
import { createAsk } from './core/ask/ask';
import { dumpChats, mergeChats } from './core/ask/store';
import { backend, initBackend } from './core/backend';
import { keychainAiKeys } from './main/platform/aiKeys';
import { createImporter } from './main/kb/importer';
import { openElectronDb, summarizeDatabase, validateSnapshot } from './main/platform/electronDb';
import { platform } from './core/platform';
import { createSync } from './core/sync/engine';
import { macSyncHost } from './main/platform/syncHost';
import { parseDeepLink } from './shared/deeplink';
import dotenv from 'dotenv';
// Load environment variables
dotenv.config();

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// bass-hub://add?url=... links. macOS sends them as 'open-url', including the
// one that launches the app, so the listener is registered at load, before
// 'ready'. A link is held until the window's UI has said it can take one.
let pendingLinks = [];
let linkReady = false;
// True once startup (database open, first window created) is finished. Until
// then a link only waits: 'ready' can fire while the database is still opening.
let startupDone = false;

const firstWindow = () => BrowserWindow.getAllWindows()[0];

const deliverLinks = () => {
  const window = firstWindow();
  if (!linkReady || !window || window.isDestroyed()) return;
  for (const url of pendingLinks.splice(0)) window.webContents.send('product-link', url);
};

const showWindow = () => {
  const window = firstWindow();
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  app.focus({ steal: true });
};

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  const url = parseDeepLink(rawUrl);
  if (!url) return; // not an add link, or not a web address: ignored
  pendingLinks = [url]; // the latest link replaces any the UI has not taken yet
  if (!startupDone) return; // startup opens the window; the UI asks for the link
  if (!firstWindow()) {
    createWindow(); // running with no window: the new UI announces itself
  } else {
    showWindow();
    deliverLinks();
  }
});

ipcMain.handle('product-link-ready', (event) => {
  if (event.sender !== firstWindow()?.webContents) return;
  linkReady = true;
  deliverLinks();
});

const createWindow = () => {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    titleBarStyle: 'hiddenInset', // Premium Mac feel
    trafficLightPosition: { x: 16, y: 16 }, // Offset for cleaner look
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false, // Allow local image display
    },
    icon: path.join(__dirname, '../../src/assets/icon.icns'),
  });

  // A new page (first load or reload) has to announce itself before it is sent
  // a link. Only a main-frame navigation counts: a map or video iframe loading
  // must not stop links, because the page does not announce itself again.
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) linkReady = false;
  });

  // and load the index.html of the app.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  // Open the DevTools.
  // mainWindow.webContents.openDevTools();
};

/** Opens and migrates the database. Runs at startup, and again after a restore. */
const openDatabase = async () => {
  const dbPath = path.join(app.getPath('userData'), 'fishing_hub_v6.db');
  await initBackend({
    db: openElectronDb(dbPath),
    device: 'mac',
    appVersion: app.getVersion(),
    dbPath,
  });
};

// iCloud sync. Off until it is turned on in Settings, once on each device.
const sync = createSync(macSyncHost(app.getPath('userData')));
const tellWindows = (channel, ...args) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, ...args);
  }
};
sync.onStatus((status) => tellWindows('sync-status-changed', status));
sync.onDataChanged(() => tellWindows('data-changed'));
ipcMain.handle('sync-status', () => sync.status());
ipcMain.handle('sync-set-enabled', (_event, enabled) => sync.setEnabled(Boolean(enabled)));
ipcMain.handle('sync-now', () => sync.syncNow());

// IPC Handlers
ipcMain.handle('get-gear', () => backend.getGear());
ipcMain.handle('add-gear', (_event, gear) => backend.addGear(gear));
ipcMain.handle('update-gear', (_event, id, gear) => backend.updateGear(id, gear));
ipcMain.handle('delete-gear', (_event, id) => backend.deleteGear(id));

// Scraping lives in src/core/extract.ts; these two just forward to it.
ipcMain.handle('extract-gear-details', (_event, url) => backend.extractGearDetails(url));
ipcMain.handle('refresh-gear-image', (_event, url) => backend.refreshGearImage(url));
ipcMain.handle('fetch-page-title', (_event, url) => backend.fetchPageTitle(url));

ipcMain.handle('save-image', async (event, filePath) => {
  try {
    if (!filePath || typeof filePath !== 'string') {
      console.error('save-image error: Invalid or missing filePath:', filePath);
      return null;
    }

    const imagesDir = path.join(app.getPath('userData'), 'gear_images');
    if (!fs.existsSync(imagesDir)) {
      fs.mkdirSync(imagesDir, { recursive: true });
    }

    const fileName = `${Date.now()}-${path.basename(filePath)}`;
    const destPath = path.join(imagesDir, fileName);

    console.log(`Copying image: ${filePath} -> ${destPath}`);
    fs.copyFileSync(filePath, destPath);
    return destPath;
  } catch (err) {
    console.error('save-image failed:', err);
    return null;
  }
});

ipcMain.handle('get-trips', () => backend.getTrips());
ipcMain.handle('add-trip', (_event, trip) => backend.addTrip(trip));
ipcMain.handle('update-trip', (_event, id, trip) => backend.updateTrip(id, trip));
ipcMain.handle('delete-trip', (_event, id) => backend.deleteTrip(id));

ipcMain.handle('get-links', () => backend.getLinks());
ipcMain.handle('add-link', (_event, link) => {
  try {
    return backend.addLink(link);
  } catch (e) {
    console.error('FAILED TO ADD LINK:', e);
    throw e;
  }
});
ipcMain.handle('update-link', (_event, id, link) => backend.updateLink(id, link));
ipcMain.handle('delete-link', (_event, id) => backend.deleteLink(id));

ipcMain.handle('get-maps-api-key', async () => {
  const dbKey = await backend.getSetting('google_maps_api_key');
  if (dbKey) return dbKey;
  return process.env.GOOGLE_MAPS_API_KEY || '';
});

ipcMain.handle('get-setting', (_event, key) => backend.getSetting(key));

ipcMain.handle('update-setting', (_event, key, value) => backend.updateSetting(key, value));

// AI settings. Calls run here, so a saved key never reaches the page.
const ai = createAi(keychainAiKeys(`${app.getName()} AI keys`));
ipcMain.handle('get-ai-key-status', () => ai.getAiKeyStatus());
ipcMain.handle('save-ai-key', (_event, provider, key) => ai.saveAiKey(provider, key));
ipcMain.handle('delete-ai-key', (_event, provider) => ai.deleteAiKey(provider));
ipcMain.handle('test-ai-key', (_event, provider) => ai.testAiKey(provider));
ipcMain.handle('list-ai-models', (_event, provider) => ai.listAiModels(provider));
ipcMain.handle('test-ai-model', (_event, task) => ai.testAiModel(task));

const ask = createAsk(ai);
ipcMain.handle('ask-chats', () => ask.askChats());
ipcMain.handle('ask-chat', (_event, id) => ask.askChat(id));
ipcMain.handle('ask-delete-chat', (_event, id) => ask.askDeleteChat(id));
ipcMain.handle('ask-question', (event, runId, chatId, question, focus) =>
  ask.askQuestion(runId, chatId, question, focus, (progress) => {
    if (!event.sender.isDestroyed()) event.sender.send('ask-progress', runId, progress);
  })
);
ipcMain.handle('ask-stop', (_event, runId) => ask.askStop(runId));

// Knowledge Base. Reading is shared with the iPad; importing is Mac only.
// The background queue tells every window when it moves, so lists can refresh.
const { api: kb, queue: kbQueue, playlist: kbPlaylist } = createImporter(ai, () => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('kb-queue-changed');
});
ipcMain.handle('kb-list-topics', () => backend.kbListTopics());
ipcMain.handle('kb-get-topic', (_event, id) => backend.kbGetTopic(id));
ipcMain.handle('kb-search', (_event, query) => backend.kbSearch(query));
ipcMain.handle('kb-ytdlp-status', () => kb.kbYtdlpStatus());
ipcMain.handle('kb-ytdlp-install', () => kb.kbYtdlpInstall());
ipcMain.handle('kb-fetch-video', (_event, url) => kb.kbFetchVideo(url));
ipcMain.handle('kb-fetch-article', (_event, url) => kb.kbFetchArticle(url));
ipcMain.handle('kb-extract', (_event, sourceId) => kb.kbExtract(sourceId));
ipcMain.handle('kb-get-extraction', (_event, sourceId) => kb.kbGetExtraction(sourceId));
ipcMain.handle('kb-add-to-topics', (_event, sourceId, chosen) => kb.kbAddToTopics(sourceId, chosen));
ipcMain.handle('kb-write-topic', (_event, topicId) => kb.kbWriteTopic(topicId));
ipcMain.handle('kb-restore-previous', (_event, topicId) => kb.kbRestorePrevious(topicId));
ipcMain.handle('kb-cancel', () => kb.kbCancel());
ipcMain.handle('kb-list-videos', (_event, url) => kb.kbListVideos(url));
ipcMain.handle('kb-queue', () => kb.kbQueue());
ipcMain.handle('kb-queue-videos', (_event, videos) => kb.kbQueueVideos(videos));
ipcMain.handle('kb-queue-writes', (_event, topics) => kb.kbQueueWrites(topics));
ipcMain.handle('kb-queue-remove', (_event, id) => kb.kbQueueRemove(id));
ipcMain.handle('kb-queue-clear', () => kb.kbQueueClear());
ipcMain.handle('kb-queue-retry', (_event, id) => kb.kbQueueRetry(id));
ipcMain.handle('kb-queue-pause', (_event, paused) => kb.kbQueuePause(paused));
ipcMain.handle('kb-pending-review', () => kb.kbPendingReview());
ipcMain.handle('kb-discard-source', (_event, sourceId) => kb.kbDiscardSource(sourceId));
ipcMain.handle('kb-playlist', () => kb.kbPlaylist());
ipcMain.handle('kb-set-playlist', (_event, url) => kb.kbSetPlaylist(url));
ipcMain.handle('kb-remove-playlist', () => kb.kbRemovePlaylist());
ipcMain.handle('kb-check-playlist', () => kb.kbCheckPlaylist());
ipcMain.handle('kb-inbox', () => kb.kbInbox());
ipcMain.handle('kb-inbox-approve', (_event, youtubeIds) => kb.kbInboxApprove(youtubeIds));
ipcMain.handle('kb-inbox-dismiss', (_event, youtubeIds) => kb.kbInboxDismiss(youtubeIds));

/**
 * YouTube's embedded player refuses to play without a web address as the
 * referrer (error 153), and the packaged app's page is a file:// one with
 * none. Naming one on YouTube's own requests is enough; checked 2026-12-17.
 */
function allowYouTubeEmbeds() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.youtube.com/*', 'https://www.youtube-nocookie.com/*'] },
    (details, callback) => {
      if (!details.requestHeaders.Referer) details.requestHeaders.Referer = 'https://basshub.app/';
      callback({ requestHeaders: details.requestHeaders });
    }
  );
}

/** One line per kind of data, so it's clear what a restore would take away. */
const compareForRestore = (file, current) =>
  [['Gear items', 'gear'], ['Trips', 'trips'], ['Quick links', 'links'], ['Knowledge base topics', 'topics']]
    .map(([label, key]) => `${label}: ${file[key]} in the backup, ${current ? current[key] : 'unknown'} on this Mac`)
    .join('\n');

// Data Backup & Restore Handlers
ipcMain.handle('export-database', async (event) => {
  const dbPath = platform().dbPath;

  const { filePath } = await dialog.showSaveDialog({
    title: 'Export Database Backup',
    defaultPath: path.join(app.getPath('downloads'), `fishing_hub_backup_${new Date().toISOString().split('T')[0]}.db`),
    filters: [{ name: 'SQLite Database', extensions: ['db'] }]
  });

  if (filePath) {
    try {
      fs.copyFileSync(dbPath, filePath);
      return { success: true, path: filePath };
    } catch (err) {
      console.error('Export failed:', err);
      return { success: false, error: err.message };
    }
  }
  return { success: false, cancelled: true };
});

ipcMain.handle('import-database', async (event) => {
  const dbPath = platform().dbPath;

  const { filePaths } = await dialog.showOpenDialog({
    title: 'Select Backup to Restore',
    filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    properties: ['openFile']
  });

  if (filePaths && filePaths.length > 0) {
    const backupPath = filePaths[0];

    if (!fs.existsSync(backupPath)) {
      return { success: false, error: 'File not found' };
    }

    // Reject an incompatible or corrupt file before it replaces anything.
    const validation = validateSnapshot(backupPath);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }

    try {
      const syncing = sync.isEnabled();
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Cancel', 'Restore'],
        defaultId: 0,
        title: 'Confirm Restore',
        message: syncing
          ? 'Replace everything on this Mac and on your iPad with this backup?'
          : 'Replace everything on this Mac with this backup?',
        detail:
          `${compareForRestore(validation.summary, summarizeDatabase(dbPath))}\n\n` +
          (syncing
            ? 'iCloud sync is on, so this backup becomes the current version on both devices: anything that is not in it is removed from the iPad too. Each device keeps a backup of what it had. The Knowledge Base on the iPad follows this Mac. Ask AI chats are merged, so each device keeps its own and gains the backup\'s.'
            : 'Nothing else is merged: anything else that is only on this Mac will be lost. Ask AI chats are merged, so this Mac keeps its own and gains the backup\'s.')
      });

      if (response === 1) {
        // Close first: copying over a file with an open handle is undefined
        // behaviour. Then reopen in place, because after app.relaunch() macOS
        // kills the new copy's window process along with the old app.
        // With sync on, sync.restore wraps this: it catches up first, keeps a
        // backup, and stamps the restored items so they win on the other device.
        await sync.restore(async () => {
          await kbQueue.suspend();
          // Ask AI chats are merged, not replaced: each device keeps its own.
          const chats = await dumpChats();
          await platform().db.close?.();
          try {
            fs.copyFileSync(backupPath, dbPath);
          } finally {
            await openDatabase();
            await mergeChats(chats);
            await kbQueue.start();
          }
        });
        for (const window of BrowserWindow.getAllWindows()) window.webContents.reload();
        return { success: true };
      }
    } catch (err) {
      console.error('Import failed:', err);
      return { success: false, error: err.message };
    }
  }
  return { success: false, cancelled: true };
});

app.whenReady().then(async () => {
  // Before any window can issue an IPC call.
  await openDatabase();
  // Carries on with any imports left queued when the app last quit.
  await kbQueue.start();
  // Looks for new videos in the watched playlist now and every hour.
  kbPlaylist.start();

  allowYouTubeEmbeds();
  createWindow();
  startupDone = true;
  void sync.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('browser-window-focus', () => void sync.onForeground());

// Upload what is waiting before quitting, once.
let flushed = false;
app.on('before-quit', (event) => {
  if (flushed || !sync.isEnabled()) return;
  event.preventDefault();
  flushed = true;
  Promise.race([sync.flush(), new Promise((resolve) => setTimeout(resolve, 8000))]).finally(() => {
    sync.stop();
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
