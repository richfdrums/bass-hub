// Fetches a YouTube video's details and English captions with yt-dlp. No
// video is downloaded.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captionWords } from '../../core/kb/captions';
import type { NewVideo } from '../../core/kb/store';
import type { KbErrorCode } from '../../shared/kb';
import { YtdlpError, ytdlp } from './ytdlp';

/** A failure with a message ready to show, and a code the page can act on. */
export class FetchError extends Error {
  constructor(readonly code: KbErrorCode, message: string) {
    super(message);
  }
}

/** The 11-character video ID from any common YouTube URL, or null. */
export function youtubeId(url: string): string | null {
  return url.trim().match(/(?:youtu\.be\/|[?&]v=|\/(?:shorts|live|embed|v)\/)([\w-]{11})(?![\w-])/)?.[1] ?? null;
}

/** Turns yt-dlp's complaints into something the user can act on. */
function explain(stderr: string): FetchError {
  const text = stderr.toLowerCase();
  if (text.includes('private video')) return new FetchError('unavailable', 'This video is private.');
  if (/removed|no longer available|(video|is) unavailable|does not exist|account .* terminated/.test(text)) {
    return new FetchError('unavailable', 'This video has been removed or is unavailable.');
  }
  if (text.includes('confirm your age')) {
    return new FetchError('unavailable', 'YouTube only shows this video to signed-in adults, so it can’t be imported.');
  }
  if (/live event|premieres? in|is upcoming/.test(text)) {
    return new FetchError('unavailable', 'This video hasn’t been broadcast yet.');
  }
  if (/http error 429|too many requests/.test(text)) {
    return new FetchError('rate-limited', 'YouTube is limiting requests from this Mac for now. Wait a few minutes and try again.');
  }
  if (/unable to download|getaddrinfo|timed out|network|connection/.test(text)) {
    return new FetchError('failed', "Couldn't reach YouTube. Check your internet connection.");
  }
  const last = stderr.trim().split('\n').filter((l) => l.startsWith('ERROR')).pop() ?? stderr.trim().split('\n').pop();
  return new FetchError('ytdlp', `yt-dlp couldn't read this video: ${last || 'no details given'}. Updating yt-dlp in Settings may fix it.`);
}

/** Runs yt-dlp, turning its failures into messages for the user. */
async function run(args: string[], signal?: AbortSignal): Promise<void> {
  try {
    await ytdlp(args, signal);
  } catch (err) {
    if (err instanceof YtdlpError && err.message === 'Cancelled.') throw new FetchError('cancelled', 'Cancelled.');
    if (err instanceof YtdlpError && 'stderr' in err) throw explain(String((err as { stderr: string }).stderr || err.message));
    if (err instanceof YtdlpError) throw new FetchError('ytdlp', err.message);
    throw err;
  }
}

/** An English caption track the creator wrote, such as "en" or "en-US", if the video has one. */
const creatorTrack = (subtitles: Record<string, unknown> | undefined): string | null =>
  Object.keys(subtitles ?? {}).find((lang) => /^en(-[A-Za-z]+)?$/.test(lang) && lang !== 'en-orig') ?? null;

/**
 * Fetches the details and the original automatic captions ("en-orig") in one
 * run. YouTube's automatic "en" track is a machine translation, and YouTube
 * throttles it hard (HTTP 429), so it is never asked for. Captions the creator
 * wrote are better, so when the details list some, a second run fetches them.
 */
export async function fetchVideo(id: string, signal?: AbortSignal): Promise<NewVideo> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bass-hub-kb-'));
  const out = path.join(dir, '%(id)s.%(ext)s');
  const url = `https://www.youtube.com/watch?v=${id}`;
  try {
    await run(
      [
        '--skip-download', '--no-playlist', '--write-info-json', '--write-auto-subs',
        '--sub-langs', 'en-orig', '--sub-format', 'json3', '-o', out, url,
      ],
      signal
    );

    const infoFile = path.join(dir, `${id}.info.json`);
    if (!fs.existsSync(infoFile)) throw new FetchError('ytdlp', 'yt-dlp didn’t return the video’s details. Updating yt-dlp in Settings may fix it.');
    const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));

    const track = creatorTrack(info.subtitles);
    if (track) {
      try {
        await run(['--skip-download', '--no-playlist', '--write-subs', '--sub-langs', track, '--sub-format', 'json3', '-o', out, url], signal);
      } catch (err) {
        // The automatic captions will do, unless there are none.
        if (err instanceof FetchError && err.code === 'cancelled') throw err;
        console.warn(`Creator captions for ${id} failed, using the automatic ones:`, err instanceof Error ? err.message : err);
      }
    }

    // Captions the creator wrote come first, then YouTube's automatic ones.
    const captionFile = [track, 'en-orig']
      .filter((lang): lang is string => Boolean(lang))
      .map((lang) => path.join(dir, `${id}.${lang}.json3`))
      .find((f) => fs.existsSync(f));
    const words = captionFile ? captionWords(JSON.parse(fs.readFileSync(captionFile, 'utf8'))) : [];
    if (!words.length) {
      throw new FetchError('no-captions', 'This video has no English captions, so there is nothing to read. Bass Hub doesn’t transcribe videos itself.');
    }

    return {
      url: `https://www.youtube.com/watch?v=${id}`,
      youtubeId: id,
      title: info.title || id,
      creator: info.channel || info.uploader || null,
      publishedAt: info.upload_date ? String(info.upload_date).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3') : null,
      durationS: typeof info.duration === 'number' ? Math.round(info.duration) : null,
      description: info.description || '',
      chapters: (info.chapters || []).map((c: { start_time: number; title: string }) => ({
        start: Math.floor(c.start_time),
        title: c.title,
      })),
      tags: info.tags || [],
      words,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The most videos a channel or playlist list fetches: 500 take about 10 seconds. */
const LIST_LIMIT = 500;

/**
 * The address to list for a channel or playlist link, or null for anything
 * else. A channel without a tab lists its Videos tab, which leaves out Shorts.
 */
export function listAddress(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(url.hostname)) return null;
  const list = url.searchParams.get('list');
  if (list && /^[\w-]+$/.test(list)) return `https://www.youtube.com/playlist?list=${list}`;
  const channel = url.pathname.match(/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/([a-z]+))?\/?$/i);
  if (!channel) return null;
  const tab = channel[2]?.toLowerCase();
  return `https://www.youtube.com/${channel[1]}/${tab === 'streams' || tab === 'shorts' ? tab : 'videos'}`;
}

export interface ListedVideo {
  youtubeId: string;
  title: string;
  durationS: number | null;
  views: number | null;
}

/** A channel's or playlist's videos, without fetching each one. */
export async function listVideos(address: string, signal?: AbortSignal): Promise<{ title: string; videos: ListedVideo[]; capped: boolean }> {
  let stdout: string;
  try {
    ({ stdout } = await ytdlp(['--flat-playlist', '-J', '--playlist-end', String(LIST_LIMIT + 1), address], signal));
  } catch (err) {
    if (err instanceof YtdlpError && err.message === 'Cancelled.') throw new FetchError('cancelled', 'Cancelled.');
    if (err instanceof YtdlpError && 'stderr' in err) {
      const text = String((err as { stderr: string }).stderr || err.message);
      if (/does not exist|not found|404|unavailable/i.test(text)) {
        throw new FetchError('unavailable', 'YouTube has no channel or playlist at that address.');
      }
      throw explain(text);
    }
    throw err;
  }
  const info = JSON.parse(stdout);
  const entries: { id?: string; title?: string; duration?: number; view_count?: number; live_status?: string }[] =
    info.entries ?? [];
  const videos = entries
    .filter((e) => e.id && /^[\w-]{11}$/.test(e.id) && e.live_status !== 'is_upcoming' && e.live_status !== 'is_live')
    .slice(0, LIST_LIMIT)
    .map((e) => ({
      youtubeId: e.id!,
      title: e.title || e.id!,
      durationS: typeof e.duration === 'number' ? Math.round(e.duration) : null,
      views: typeof e.view_count === 'number' ? e.view_count : null,
    }));
  return { title: info.title || 'Videos', videos, capped: entries.length > LIST_LIMIT };
}
