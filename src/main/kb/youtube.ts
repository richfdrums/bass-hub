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
  if (/unable to download|getaddrinfo|timed out|network|connection/.test(text)) {
    return new FetchError('failed', "Couldn't reach YouTube. Check your internet connection.");
  }
  const last = stderr.trim().split('\n').filter((l) => l.startsWith('ERROR')).pop() ?? stderr.trim().split('\n').pop();
  return new FetchError('ytdlp', `yt-dlp couldn't read this video: ${last || 'no details given'}. Updating yt-dlp in Settings may fix it.`);
}

export async function fetchVideo(id: string, signal?: AbortSignal): Promise<NewVideo> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bass-hub-kb-'));
  try {
    try {
      await ytdlp(
        [
          '--skip-download', '--no-playlist', '--write-info-json', '--write-subs', '--write-auto-subs',
          '--sub-langs', 'en,en-orig', '--sub-format', 'json3',
          '-o', path.join(dir, '%(id)s.%(ext)s'), `https://www.youtube.com/watch?v=${id}`,
        ],
        signal
      );
    } catch (err) {
      if (err instanceof YtdlpError && err.message === 'Cancelled.') throw new FetchError('cancelled', 'Cancelled.');
      if (err instanceof YtdlpError && 'stderr' in err) throw explain(String((err as { stderr: string }).stderr || err.message));
      if (err instanceof YtdlpError) throw new FetchError('ytdlp', err.message);
      throw err;
    }

    const infoFile = path.join(dir, `${id}.info.json`);
    if (!fs.existsSync(infoFile)) throw new FetchError('ytdlp', 'yt-dlp didn’t return the video’s details. Updating yt-dlp in Settings may fix it.');
    const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));

    // Captions the creator wrote come first, then YouTube's automatic ones.
    const captionFile = ['en', 'en-orig'].map((lang) => path.join(dir, `${id}.${lang}.json3`)).find((f) => fs.existsSync(f));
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
