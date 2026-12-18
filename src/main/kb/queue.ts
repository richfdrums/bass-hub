// The background import queue: reads videos and writes articles one at a
// time, so a batch can be left running. Items live in kb_queue, so the queue
// carries on after a restart; whether it is paused is kept in settings.

import type { Ai } from '../../core/ai';
import { backend } from '../../core/backend';
import { extractSource, writeTopic } from '../../core/kb/pipeline';
import { awaitingReview, queue, sources, type QueueRow, inbox } from '../../core/kb/store';
import type { KbQueueState } from '../../shared/kb';
import { failure } from './errors';
import { fetchVideo } from './youtube';

const PAUSED = 'kb_queue_paused';
/** A short gap between videos, so a batch doesn't hit YouTube back to back. */
const GAP_MS = 8_000;
/** After YouTube says 429, wait this long, doubling each time it repeats. */
const FIRST_WAIT_MS = 2 * 60_000;
const LONGEST_WAIT_MS = 30 * 60_000;

/** Resolves after `ms`, or as soon as the signal aborts. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

export interface ImportQueue {
  state(): Promise<KbQueueState>;
  /** Starts running what is queued. Called at launch and after a restore. */
  start(): Promise<void>;
  /** Stops the running item and puts it back, so the database can be closed. */
  suspend(): Promise<void>;
  pause(paused: boolean): Promise<void>;
  /** Stops the item if it is running, and runs the next one. */
  remove(id: number): Promise<void>;
  /** Called after items are added or retried. */
  kick(): void;
}

export function createQueue(ai: Ai, notify: () => void): ImportQueue {
  let loop: Promise<void> | null = null;
  let running: { id: number; controller: AbortController; step: string; startedAt: number } | null = null;
  /** Set while the queue stops for a reason of its own, such as a missing key. */
  let stoppedFor: string | null = null;
  let suspended = false;
  /** Set while waiting out YouTube's rate limit. */
  let waitingUntil: number | null = null;
  let nextWait = FIRST_WAIT_MS;
  /** Aborts a wait, so pausing or suspending doesn't hang on it. */
  let waitController = new AbortController();
  let lastVideoAt = 0;

  const pausedReason = async (): Promise<string | null> =>
    stoppedFor ?? ((await backend.getSetting(PAUSED)) === '1' ? 'Paused.' : null);

  const setStep = (step: string) => {
    if (running) running.step = step;
    notify();
  };

  async function runVideo(item: QueueRow, signal: AbortSignal) {
    const id = item.youtube_id!;
    let source = await sources.byYoutubeId(id);
    if (source && source.status !== 'fetched') return; // Already read, by the queue or the import dialog.
    if (!source) {
      const gap = lastVideoAt + GAP_MS - Date.now();
      if (gap > 0) {
        setStep('Waiting');
        await sleep(gap, signal);
        if (signal.aborted) throw new Error('Cancelled.');
      }
      lastVideoAt = Date.now();
      setStep('Fetching captions');
      const video = await fetchVideo(id, signal);
      await sources.addVideo(video);
      source = await sources.byYoutubeId(id);
    }
    setStep('Reading');
    await extractSource(ai, source!.id, signal);
  }

  async function run() {
    for (;;) {
      if (suspended || (await pausedReason())) return;
      const item = await queue.next();
      if (!item) return;
      const controller = new AbortController();
      running = { id: item.id, controller, step: item.kind === 'write' ? 'Writing' : 'Starting', startedAt: Date.now() };
      await queue.setState(item.id, 'running');
      notify();
      try {
        if (item.kind === 'video') await runVideo(item, controller.signal);
        else await writeTopic(ai, item.topic_id!, controller.signal);
        await queue.remove(item.id);
        if (item.kind === 'video') nextWait = FIRST_WAIT_MS;
      } catch (err) {
        if (controller.signal.aborted) {
          // Removed, paused or suspended: remove() deletes the row itself.
          if (suspended || (await pausedReason())) await queue.setState(item.id, 'queued');
        } else {
          const result = failure(err);
          if (!result.ok && (result.code === 'no-key' || result.code === 'no-model')) {
            // Every item would fail the same way, so stop until it is fixed.
            stoppedFor = result.message;
            await queue.setState(item.id, 'queued');
          } else if (!result.ok && result.code === 'rate-limited') {
            // Try the same video again once YouTube lets up.
            await queue.setState(item.id, 'queued');
            waitingUntil = Date.now() + nextWait;
            const wait = nextWait;
            nextWait = Math.min(nextWait * 2, LONGEST_WAIT_MS);
            running = null;
            notify();
            await sleep(wait, waitController.signal);
            waitingUntil = null;
          } else if (!result.ok) {
            await queue.setState(item.id, 'failed', result.message);
          }
        }
      } finally {
        running = null;
        notify();
      }
    }
  }

  function kick() {
    if (loop) return;
    loop = run()
      .catch((err) => console.error('Import queue stopped:', err))
      .finally(() => {
        loop = null;
        notify();
      });
  }

  return {
    async state() {
      const rows = await queue.list();
      return {
        items: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title || (r.kind === 'write' ? 'An article' : r.youtube_id || 'A video'),
          youtubeId: r.youtube_id,
          topicId: r.topic_id,
          state: r.state,
          step: running?.id === r.id ? running.step : null,
          startedAt: running?.id === r.id ? running.startedAt : null,
          error: r.error,
        })),
        paused: await pausedReason(),
        waitingUntil,
        reviewCount: (await awaitingReview()).length,
        inboxCount: await inbox.count(),
      };
    },

    async start() {
      suspended = false;
      waitController = new AbortController();
      await queue.requeueRunning();
      kick();
    },

    async suspend() {
      suspended = true;
      running?.controller.abort();
      waitController.abort();
      await loop;
    },

    async pause(paused) {
      stoppedFor = null;
      await backend.updateSetting(PAUSED, paused ? '1' : '');
      if (paused) {
        running?.controller.abort();
        waitController.abort();
        await loop;
      } else {
        waitController = new AbortController();
        nextWait = FIRST_WAIT_MS;
        kick();
      }
      notify();
    },

    async remove(id) {
      if (running?.id === id) running.controller.abort();
      await queue.remove(id);
      notify();
    },

    kick() {
      notify();
      kick();
    },
  };
}
