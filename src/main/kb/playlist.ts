// Watches one unlisted YouTube playlist and puts its new videos in the inbox
// (kb_inbox), where they wait to be approved. Mac only, like importing.
// Checking only lists the playlist, so it costs nothing.

import { settings } from '../../core/db';
import { inbox, videoStates } from '../../core/kb/store';
import type { KbPlaylist } from '../../shared/kb';
import { FetchError, listAddress, listVideos } from './youtube';
import { ytdlpStatus } from './ytdlp';

const SETTING = 'kb_playlist';
const EVERY_MS = 60 * 60 * 1000;
/** The first check waits for the app to settle after launch. */
const FIRST_CHECK_MS = 10 * 1000;

async function saved(): Promise<KbPlaylist | null> {
  const value = await settings.get(SETTING);
  if (!value) return null;
  try {
    return JSON.parse(value) as KbPlaylist;
  } catch {
    return null;
  }
}

const save = (playlist: KbPlaylist) => settings.set(SETTING, JSON.stringify(playlist));

/** A playlist link, or null. Channels are refused: only a playlist is watched. */
function playlistAddress(link: string): string | null {
  const address = listAddress(link);
  return address?.includes('/playlist?list=') ? address : null;
}

/** Why a playlist can't be read, in words for Settings. */
function explain(err: unknown): string {
  if (err instanceof FetchError && err.code === 'unavailable') {
    return 'YouTube won’t show this playlist. If it’s private, make it unlisted: on YouTube, open the playlist, then change its visibility.';
  }
  return err instanceof Error ? err.message : String(err);
}

export interface PlaylistWatcher {
  get(): Promise<KbPlaylist | null>;
  set(url: string): Promise<KbPlaylist>;
  remove(): Promise<void>;
  /** Checks now. Throws only when the link is gone; a failed check is saved on the playlist. */
  check(): Promise<KbPlaylist | null>;
  /** Checks soon after launch, then every hour. */
  start(): void;
}

/** `notify` is called when the inbox may have changed. */
export function createPlaylistWatcher(notify: () => void): PlaylistWatcher {
  let checking: Promise<KbPlaylist | null> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** Lists the playlist and adds the videos that are new anywhere in Bass Hub. */
  async function read(address: string, beforeAdding?: () => Promise<void>): Promise<{ title: string; count: number }> {
    const list = await listVideos(address);
    await beforeAdding?.();
    const known = await videoStates(list.videos.map((v) => v.youtubeId));
    const fresh = list.videos.filter((v) => !known.has(v.youtubeId));
    if (await inbox.add(fresh.map((v) => ({ youtubeId: v.youtubeId, title: v.title, durationS: v.durationS })))) notify();
    return { title: list.title, count: list.videos.length };
  }

  async function runCheck(): Promise<KbPlaylist | null> {
    const playlist = await saved();
    if (!playlist) return null;
    let next: KbPlaylist;
    if (!(await ytdlpStatus()).installed) {
      next = { ...playlist, error: 'The YouTube reader isn’t installed yet. Install it below.' };
    } else {
      try {
        const { title, count } = await read(playlist.url);
        next = { ...playlist, title, videoCount: count, checkedAt: new Date().toISOString(), error: null };
      } catch (err) {
        next = { ...playlist, checkedAt: new Date().toISOString(), error: explain(err) };
      }
    }
    // The playlist may have been removed or replaced while this ran.
    if ((await saved())?.url === playlist.url) await save(next);
    notify();
    return next;
  }

  const watcher: PlaylistWatcher = {
    get: saved,

    async set(url) {
      const address = playlistAddress(url);
      if (!address) {
        throw new FetchError('not-youtube', 'That isn’t a YouTube playlist link. Use the link from the playlist’s Share button.');
      }
      if (!(await ytdlpStatus()).installed) {
        throw new FetchError('failed', 'Install the YouTube reader below first.');
      }
      const current = await saved();
      let listed: { title: string; count: number };
      try {
        // Another playlist's inbox is cleared only once this one has been read.
        listed = await read(address, async () => {
          if (current?.url !== address) await inbox.clear();
        });
      } catch (err) {
        throw new FetchError('unavailable', explain(err));
      }
      const playlist: KbPlaylist = {
        url: address,
        title: listed.title,
        videoCount: listed.count,
        checkedAt: new Date().toISOString(),
        error: null,
      };
      await save(playlist);
      notify();
      return playlist;
    },

    async remove() {
      await settings.set(SETTING, '');
      await inbox.clear();
      notify();
    },

    check() {
      // A check already running answers for this one too.
      checking ??= runCheck().finally(() => {
        checking = null;
      });
      return checking;
    },

    start() {
      if (timer) return;
      setTimeout(() => watcher.check().catch((err) => console.error('Playlist check failed:', err)), FIRST_CHECK_MS);
      timer = setInterval(() => watcher.check().catch((err) => console.error('Playlist check failed:', err)), EVERY_MS);
    },
  };
  return watcher;
}
