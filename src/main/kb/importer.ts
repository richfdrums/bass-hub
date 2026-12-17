// The Mac's import API: fetching with yt-dlp, then the shared AI steps. One
// step runs at a time, and kbCancel stops it.

import type { Ai } from '../../core/ai';
import { AiError } from '../../core/ai/client';
import { addToTopics, extractSource, savedExtraction, writeTopic } from '../../core/kb/pipeline';
import { sources, topics } from '../../core/kb/store';
import type { KbErrorCode, KbResult, KnowledgeImportApi } from '../../shared/kb';
import { FetchError, fetchVideo, youtubeId } from './youtube';
import { YtdlpError, installYtdlp, ytdlpStatus } from './ytdlp';

export function createImporter(ai: Ai): KnowledgeImportApi {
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

  return {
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
  };
}

function failure(err: unknown): KbResult<never> {
  if (err instanceof FetchError) {
    const sourceId = (err as FetchError & { sourceId?: number }).sourceId;
    return sourceId ? { ok: false, code: err.code, message: err.message, sourceId } : { ok: false, code: err.code, message: err.message };
  }
  if (err instanceof YtdlpError) return { ok: false, code: 'ytdlp', message: err.message };
  if (err instanceof AiError) {
    let code: KbErrorCode = 'failed';
    if (/^No .* API key is saved/.test(err.message)) code = 'no-key';
    else if (/^No model is chosen/.test(err.message)) code = 'no-model';
    return { ok: false, code, message: err.message };
  }
  console.error('Knowledge base step failed:', err);
  return { ok: false, code: 'failed', message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}` };
}
