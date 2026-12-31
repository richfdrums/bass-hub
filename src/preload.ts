// Desktop shell of the shared API: every call crosses IPC to src/main.js.
// The iPad implements the same interface in-process (src/ios/main.jsx).

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Api } from './shared/api';
import type { AskProgress } from './shared/ask';
import type { SyncStatus } from './shared/sync';

const api: Api = {
  getGear: () => ipcRenderer.invoke('get-gear'),
  addGear: (gear) => ipcRenderer.invoke('add-gear', gear),
  updateGear: (id, gear) => ipcRenderer.invoke('update-gear', id, gear),
  deleteGear: (id) => ipcRenderer.invoke('delete-gear', id),
  saveImage: (filePath) => ipcRenderer.invoke('save-image', filePath),
  extractGearDetails: (url) => ipcRenderer.invoke('extract-gear-details', url),
  refreshGearImage: (url) => ipcRenderer.invoke('refresh-gear-image', url),
  getFilePath: (file) => webUtils.getPathForFile(file),

  getTrips: () => ipcRenderer.invoke('get-trips'),
  addTrip: (trip) => ipcRenderer.invoke('add-trip', trip),
  updateTrip: (id, trip) => ipcRenderer.invoke('update-trip', id, trip),
  deleteTrip: (id) => ipcRenderer.invoke('delete-trip', id),

  getLinks: () => ipcRenderer.invoke('get-links'),
  addLink: (link) => ipcRenderer.invoke('add-link', link),
  updateLink: (id, link) => ipcRenderer.invoke('update-link', id, link),
  deleteLink: (id) => ipcRenderer.invoke('delete-link', id),
  fetchPageTitle: (url) => ipcRenderer.invoke('fetch-page-title', url),
  getMapsApiKey: () => ipcRenderer.invoke('get-maps-api-key'),
  exportDatabase: () => ipcRenderer.invoke('export-database'),
  importDatabase: () => ipcRenderer.invoke('import-database'),

  // Tells the main process the UI can take a link, which sends any it was
  // holding (the one that opened the app) and then each new one as it arrives.
  onProductLink: (listener) => {
    const handler = (_event: unknown, url: string) => listener(url);
    ipcRenderer.on('product-link', handler);
    void ipcRenderer.invoke('product-link-ready');
    return () => {
      ipcRenderer.removeListener('product-link', handler);
    };
  },
  getSyncStatus: () => ipcRenderer.invoke('sync-status'),
  setSyncEnabled: (enabled) => ipcRenderer.invoke('sync-set-enabled', enabled),
  syncNow: () => ipcRenderer.invoke('sync-now'),
  onSyncStatus: (listener) => {
    const handler = (_event: unknown, status: SyncStatus) => listener(status);
    ipcRenderer.on('sync-status-changed', handler);
    return () => {
      ipcRenderer.removeListener('sync-status-changed', handler);
    };
  },
  onDataChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('data-changed', handler);
    return () => {
      ipcRenderer.removeListener('data-changed', handler);
    };
  },
  getSetting: (key) => ipcRenderer.invoke('get-setting', key),
  updateSetting: (key, value) => ipcRenderer.invoke('update-setting', key, value),

  getAiKeyStatus: () => ipcRenderer.invoke('get-ai-key-status'),
  saveAiKey: (provider, key) => ipcRenderer.invoke('save-ai-key', provider, key),
  deleteAiKey: (provider) => ipcRenderer.invoke('delete-ai-key', provider),
  testAiKey: (provider) => ipcRenderer.invoke('test-ai-key', provider),
  listAiModels: (provider) => ipcRenderer.invoke('list-ai-models', provider),
  testAiModel: (task) => ipcRenderer.invoke('test-ai-model', task),

  askChats: () => ipcRenderer.invoke('ask-chats'),
  askChat: (id) => ipcRenderer.invoke('ask-chat', id),
  askDeleteChat: (id) => ipcRenderer.invoke('ask-delete-chat', id),
  // Progress arrives as events tagged with the caller's run id until the answer is done.
  async askQuestion(runId, chatId, question, focus, onProgress) {
    const listener = (_event: Electron.IpcRendererEvent, from: string, progress: AskProgress) => {
      if (from === runId) onProgress(progress);
    };
    ipcRenderer.on('ask-progress', listener);
    try {
      return await ipcRenderer.invoke('ask-question', runId, chatId, question, focus);
    } finally {
      ipcRenderer.removeListener('ask-progress', listener);
    }
  },
  askStop: (runId) => ipcRenderer.invoke('ask-stop', runId),

  kbListTopics: () => ipcRenderer.invoke('kb-list-topics'),
  kbGetTopic: (id) => ipcRenderer.invoke('kb-get-topic', id),
  kbSearch: (query) => ipcRenderer.invoke('kb-search', query),
  kbYtdlpStatus: () => ipcRenderer.invoke('kb-ytdlp-status'),
  kbYtdlpInstall: () => ipcRenderer.invoke('kb-ytdlp-install'),
  kbFetchVideo: (url) => ipcRenderer.invoke('kb-fetch-video', url),
  kbFetchArticle: (url) => ipcRenderer.invoke('kb-fetch-article', url),
  kbExtract: (sourceId) => ipcRenderer.invoke('kb-extract', sourceId),
  kbGetExtraction: (sourceId) => ipcRenderer.invoke('kb-get-extraction', sourceId),
  kbAddToTopics: (sourceId, chosen) => ipcRenderer.invoke('kb-add-to-topics', sourceId, chosen),
  kbWriteTopic: (topicId) => ipcRenderer.invoke('kb-write-topic', topicId),
  kbRestorePrevious: (topicId) => ipcRenderer.invoke('kb-restore-previous', topicId),
  kbCancel: () => ipcRenderer.invoke('kb-cancel'),
  kbListVideos: (url) => ipcRenderer.invoke('kb-list-videos', url),
  kbQueue: () => ipcRenderer.invoke('kb-queue'),
  kbQueueVideos: (videos) => ipcRenderer.invoke('kb-queue-videos', videos),
  kbQueueWrites: (topics) => ipcRenderer.invoke('kb-queue-writes', topics),
  kbQueueRemove: (id) => ipcRenderer.invoke('kb-queue-remove', id),
  kbQueueClear: () => ipcRenderer.invoke('kb-queue-clear'),
  kbQueueRetry: (id) => ipcRenderer.invoke('kb-queue-retry', id),
  kbQueuePause: (paused) => ipcRenderer.invoke('kb-queue-pause', paused),
  kbOnQueueChange: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('kb-queue-changed', listener);
    return () => ipcRenderer.removeListener('kb-queue-changed', listener);
  },
  kbPendingReview: () => ipcRenderer.invoke('kb-pending-review'),
  kbDiscardSource: (sourceId) => ipcRenderer.invoke('kb-discard-source', sourceId),
  kbPlaylist: () => ipcRenderer.invoke('kb-playlist'),
  kbSetPlaylist: (url) => ipcRenderer.invoke('kb-set-playlist', url),
  kbRemovePlaylist: () => ipcRenderer.invoke('kb-remove-playlist'),
  kbCheckPlaylist: () => ipcRenderer.invoke('kb-check-playlist'),
  kbInbox: () => ipcRenderer.invoke('kb-inbox'),
  kbInboxApprove: (youtubeIds) => ipcRenderer.invoke('kb-inbox-approve', youtubeIds),
  kbInboxDismiss: (youtubeIds) => ipcRenderer.invoke('kb-inbox-dismiss', youtubeIds),
};

contextBridge.exposeInMainWorld('fishingApi', api);
