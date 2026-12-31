// iPad entry point. This file is the whole "main process": it opens the
// database, wires the shared backend up to window.fishingApi, and renders the
// same <App /> the Electron renderer uses. There is no IPC here — calls go
// straight into src/core/.

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '../App.jsx';
import { backend, initBackend } from '../core/backend';
import { setLocalImageResolver } from '../components/GearImage.jsx';
import { openIosDb } from './platform/iosDb';
import { createSnapshots } from './platform/snapshots';
import { iosSyncHost } from './platform/syncHost';
import { createSync, type Sync } from '../core/sync/engine';
import { YouTubePlayer } from './platform/plugins';
import { keychainAiKeys } from './platform/aiKeys';
import { createAi } from '../core/ai';
import type { Fetch } from '../core/ai/client';
import { createAsk } from '../core/ask/ask';
import type { Api } from '../shared/api';
import { App as CapacitorApp } from '@capacitor/app';
import { parseDeepLink } from '../shared/deeplink';

const DB_NAME = 'fishing_hub_v6.db';

function showFatal(message: string) {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div style="padding:64px 24px;font:15px -apple-system,system-ui;color:#e6edf3;background:#0a0a0a;min-height:100vh">
      <h2 style="margin:0 0 12px">Bass Hub could not start</h2>
      <pre style="white-space:pre-wrap;color:#f85149;font:12px ui-monospace,monospace">${message}</pre>
    </div>`;
}

/**
 * The iPad implements the shared CoreApi in-process, adds the snapshot
 * exchange, and stubs out the desktop-only file/dialog methods.
 */
/**
 * The web view's own fetch. CapacitorHttp replaces window.fetch with one that
 * returns a reply only once it's complete, which would stop AI answers from
 * streaming; both AI providers accept requests from a page.
 */
function webFetch(): Fetch {
  const original = (window as Window & { CapacitorWebFetch?: Fetch }).CapacitorWebFetch;
  return original ? (input, init) => original.call(window, input, init) : fetch;
}

function installApi(path: string, sync: Sync): void {
  const ai = createAi(keychainAiKeys, webFetch());
  const api: Api = {
    ...backend,
    ...createSnapshots(sync),

    getSyncStatus: () => sync.status(),
    setSyncEnabled: (enabled) => sync.setEnabled(enabled),
    syncNow: () => sync.syncNow(),
    onSyncStatus: (listener) => sync.onStatus(listener),
    onDataChanged: (listener) => sync.onDataChanged(listener),

    // Keys live in this iPad's Keychain; models are in settings, so a snapshot
    // from the Mac brings its choices.
    getAiKeyStatus: () => ai.getAiKeyStatus(),
    saveAiKey: (provider, key) => ai.saveAiKey(provider, key),
    deleteAiKey: (provider) => ai.deleteAiKey(provider),
    testAiKey: (provider) => ai.testAiKey(provider),
    listAiModels: (provider) => ai.listAiModels(provider),
    testAiModel: (task) => ai.testAiModel(task),
    ...createAsk(ai),

    // The Maps key is baked into the bundle at build time (see
    // vite.ios.config.mjs); Settings still edits the DB copy, which is read
    // first on the next launch.
    getMapsApiKey: async () => (await backend.getSetting('google_maps_api_key')) || __MAPS_KEY__,

    // YouTube refuses embeds from this app's capacitor:// page, so videos play
    // in a native view over it (YouTubePlayerPlugin.swift).
    kbPlayerPlay: (options) => YouTubePlayer.play(options),
    kbPlayerPlace: (frame) => YouTubePlayer.place(frame),
    kbPlayerClose: () => YouTubePlayer.close(),

    // bass-hub://add?url=... links. Capacitor keeps the one that launched the
    // app until a listener asks for it, so a cold start is not lost.
    onProductLink: (listener) => {
      const handle = CapacitorApp.addListener('appUrlOpen', ({ url }) => {
        const product = parseDeepLink(url);
        if (product) listener(product);
      });
      return () => {
        void handle.then((h) => h.remove());
      };
    },

    // Desktop-only until the photo-library override (P2).
    saveImage: async () => null,
    getFilePath: () => '',
    exportDatabase: async () => ({ success: false, error: 'Use Export backup on iPad' }),
    importDatabase: async () => ({ success: false, error: 'Use Restore backup on iPad' }),
  };

  // image_path is a desktop-local file, which this app cannot load. Returning
  // null makes GearImage fall back to image_url (or show nothing at all)
  // instead of a broken/empty image box. The photo-library override (P2) will
  // resolve real paths under the app container here.
  setLocalImageResolver(() => null);

  window.fishingApi = api;
  console.log(`[bass-hub] db at ${path}`);
}

async function start() {
  const { db, path } = await openIosDb(DB_NAME);
  await initBackend({ db, device: 'ipad', appVersion: __APP_VERSION__, dbPath: path });
  const sync = createSync(iosSyncHost());
  installApi(path, sync);
  void sync.start();
  // Coming to the front looks for the Mac's changes; going away uploads ours.
  void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
    void (isActive ? sync.onForeground() : sync.flush());
  });

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

start().catch((err) => {
  console.error('[bass-hub] startup failed', err);
  showFatal(err instanceof Error ? err.stack || err.message : String(err));
});
