// The Mac's import API: fetching with yt-dlp, then the shared AI steps. One
// step runs at a time, and kbCancel stops it.

import type { Ai } from '../../core/ai';
import { articleUrl, fetchArticle } from '../../core/kb/article';
import { AiError } from '../../core/ai/client';
import { addToTopics, extractSource, savedExtraction, writeTopic } from '../../core/kb/pipeline';
import { awaitingReview, discardSource, inbox, queue as queueTable, sources, topics, videoStates } from '../../core/kb/store';
import type { KbExtraction, KbResult, KnowledgeImportApi } from '../../shared/kb';
import { failure } from './errors';
import { createPlaylistWatcher, type PlaylistWatcher } from './playlist';
import { createQueue, type ImportQueue } from './queue';
import { FetchError, fetchVideo, listAddress, listVideos, youtubeId } from './youtube';
import { installYtdlp, ytdlpStatus } from './ytdlp';

/** Everything but kbOnQueueChange, which the preload builds from the event. */
export type MainImportApi = Omit<KnowledgeImportApi, 'kbOnQueueChange'>;

/**
 * Builds the import API and its background queue. `notify` is called
 * whenever the queue changes, so the page can refresh.
 */
export function createImporter(ai: Ai, notify: () => void): { api: MainImportApi; queue: ImportQueue; playlist: PlaylistWatcher } {
  const queue = createQueue(ai, notify);
  const playlist = createPlaylistWatcher(notify);
  let running: AbortController | null = null;

  /** Runs one step with a fresh cancel signal and reports any failure as a result. */
  async function step<T>(action: (signal: AbortSignal) => Promise<T>): Promise<KbResult<T>> {
    running?.abort();
    const controller = new AbortController();
    running = controller;
    try {
      return { ok: true, value: await action(controller.signal) };
    } catch (err) {
      if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: 'Cancelled.' };
      return failure(err);
    } finally {
      if (running === controller) running = null;
    }
  }

  /** For quick steps that shouldn't stop a running one. */
  async function quick<T>(action: () => Promise<T>): Promise<KbResult<T>> {
    try {
      return { ok: true, value: await action() };
    } catch (err) {
      return failure(err);
    }
  }

  const api: MainImportApi = {
    kbYtdlpStatus: () => ytdlpStatus(),

    kbYtdlpInstall: () => step(() => installYtdlp()),

    kbFetchVideo: (url) =>
      step(async (signal) => {
        const id = youtubeId(url);
        if (!id) throw new FetchError('not-youtube', 'That isn’t a YouTube video link. Paste the address of one video.');
        const existing = await sources.byYoutubeId(id);
        if (existing && existing.status === 'done') {
          const names = await sources.topicNames(existing.id);
          throw Object.assign(
            new FetchError('exists', `Already imported${names.length ? `, under ${names.join(', ')}` : ''}.`),
            { sourceId: existing.id }
          );
        }
        // Left unfinished last time: carry on from where it stopped.
        if (existing) return { sourceId: existing.id, title: existing.title, status: existing.status };
        const video = await fetchVideo(id, signal);
        const sourceId = await sources.addVideo(video);
        return { sourceId, title: video.title, status: 'fetched' as const };
      }),

    kbFetchArticle: (url) =>
      step(async (signal) => {
        const address = articleUrl(url);
        if (!address) throw new FetchError('not-article', 'That isn’t a web address.');
        const existing = await sources.byUrl(address);
        if (existing && existing.status === 'done') {
          const names = await sources.topicNames(existing.id);
          throw Object.assign(
            new FetchError('exists', `Already imported${names.length ? `, under ${names.join(', ')}` : ''}.`),
            { sourceId: existing.id }
          );
        }
        if (existing) return { sourceId: existing.id, title: existing.title, status: existing.status, videos: [] };
        const article = await fetchArticle(address, signal);
        const sourceId = await sources.addArticle(article);
        return { sourceId, title: article.title, status: 'fetched' as const, videos: article.videos };
      }),

    kbExtract: (sourceId) => step((signal) => extractSource(ai, sourceId, signal)),

    kbGetExtraction: (sourceId) =>
      quick(async () => {
        const saved = await savedExtraction(sourceId);
        if (!saved) throw new AiError('This source hasn’t been read yet.');
        return saved;
      }),

    kbAddToTopics: (sourceId, chosen) => quick(() => addToTopics(sourceId, chosen)),

    kbWriteTopic: (topicId) => step((signal) => writeTopic(ai, topicId, signal)),

    kbRestorePrevious: (topicId) =>
      quick(async () => {
        const { changes } = await topics.restorePrevious(topicId);
        if (!changes) throw new AiError('There is no earlier version to restore.');
        return null;
      }),

    async kbCancel() {
      running?.abort();
    },

    kbListVideos: (url) =>
      step(async (signal) => {
        const address = listAddress(url);
        if (!address) throw new FetchError('not-youtube', 'That isn’t a YouTube channel or playlist link.');
        const list = await listVideos(address, signal);
        const states = await videoStates(list.videos.map((v) => v.youtubeId));
        return { ...list, videos: list.videos.map((v) => ({ ...v, state: states.get(v.youtubeId) ?? null })) };
      }),

    kbQueue: () => queue.state(),

    async kbQueueVideos(videos) {
      const added = await queueTable.addVideos(videos);
      queue.kick();
      return { ...(await queue.state()), added };
    },

    async kbQueueWrites(list) {
      await queueTable.addWrites(list);
      queue.kick();
      return queue.state();
    },

    async kbQueueRemove(id) {
      await queue.remove(id);
      queue.kick();
      return queue.state();
    },

    async kbQueueClear() {
      await queueTable.clearWaiting();
      queue.kick();
      return queue.state();
    },

    async kbQueueRetry(id) {
      await queueTable.setState(id, 'queued');
      queue.kick();
      return queue.state();
    },

    async kbQueuePause(paused) {
      await queue.pause(paused);
      return queue.state();
    },

    async kbPendingReview() {
      const out: KbExtraction[] = [];
      for (const id of await awaitingReview()) {
        const saved = await savedExtraction(id);
        if (saved) out.push(saved);
      }
      return out;
    },

    kbPlaylist: () => playlist.get(),

    kbSetPlaylist: (url) => quick(() => playlist.set(url)),

    kbRemovePlaylist: () => playlist.remove(),

    kbCheckPlaylist: () =>
      quick(async () => {
        const checked = await playlist.check();
        if (!checked) throw new FetchError('not-youtube', 'No playlist is set. Add one in Settings.');
        return checked;
      }),

    kbInbox: () => inbox.list(),

    async kbInboxApprove(youtubeIds) {
      const waiting = (await inbox.list()).filter((v) => youtubeIds.includes(v.youtubeId));
      const added = await queueTable.addVideos(waiting.map((v) => ({ youtubeId: v.youtubeId, title: v.title })));
      await inbox.remove(waiting.map((v) => v.youtubeId));
      queue.kick();
      return { ...(await queue.state()), added };
    },

    async kbInboxDismiss(youtubeIds) {
      await inbox.dismiss(youtubeIds);
      notify();
      return queue.state();
    },

    kbDiscardSource: (sourceId) =>
      quick(async () => {
        if (!(await discardSource(sourceId))) throw new AiError('This source is already filed under a topic.');
        return null;
      }),
  };

  return { api, queue, playlist };
}
