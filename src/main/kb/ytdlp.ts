// yt-dlp, downloaded on first use instead of shipped in the app: it needs
// updating whenever YouTube changes, and changing a file inside the signed app
// would break its signature. Checked on 2026-12-17 from a packaged build.
//
// It is downloaded with fetch, never Electron's download manager: that marks
// files as quarantined, and Gatekeeper then refuses this ad-hoc-signed binary.

import { app } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { KbYtdlpStatus } from '../../shared/kb';

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const ASSET = 'yt-dlp_macos';
const run = promisify(execFile);

export const ytdlpPath = () => path.join(app.getPath('userData'), 'bin', 'yt-dlp');

/** A failure with a message ready to show. */
export class YtdlpError extends Error {}

export async function ytdlpStatus(): Promise<KbYtdlpStatus> {
  if (!fs.existsSync(ytdlpPath())) return { installed: false, version: null };
  try {
    const { stdout } = await run(ytdlpPath(), ['--version'], { timeout: 30_000 });
    return { installed: true, version: stdout.trim() };
  } catch {
    // Present but broken: installing again replaces it.
    return { installed: false, version: null };
  }
}

/** Downloads the latest release, checks it against the published SHA-256 sums, and swaps it in. */
export async function installYtdlp(): Promise<KbYtdlpStatus> {
  const fetchOk = async (url: string) => {
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new YtdlpError("Couldn't download yt-dlp. Check your internet connection.");
    }
    if (!response.ok) throw new YtdlpError(`Couldn't download yt-dlp (GitHub returned ${response.status}).`);
    return response;
  };

  const sums = await (await fetchOk(RELEASES + 'SHA2-256SUMS')).text();
  const expected = sums.split('\n').find((line) => line.trim().endsWith(` ${ASSET}`))?.split(/\s+/)[0];
  if (!expected) throw new YtdlpError('The yt-dlp release has no macOS build listed.');

  const bytes = Buffer.from(await (await fetchOk(RELEASES + ASSET)).arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new YtdlpError("The yt-dlp download didn't match its published checksum, so it wasn't installed.");
  }

  const target = ytdlpPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(`${target}.download`, bytes, { mode: 0o755 });
  fs.renameSync(`${target}.download`, target);

  const status = await ytdlpStatus();
  if (!status.installed) throw new YtdlpError('yt-dlp was downloaded but won’t run on this Mac.');
  return status;
}

/** Runs yt-dlp, installing it first if needed. Each run takes about 3 seconds to start. */
export async function ytdlp(args: string[], signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
  if (!fs.existsSync(ytdlpPath())) await installYtdlp();
  try {
    return await run(ytdlpPath(), args, { maxBuffer: 64 * 1024 * 1024, signal, timeout: 180_000 });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (e.name === 'AbortError') throw new YtdlpError('Cancelled.');
    if (e.killed) throw new YtdlpError('yt-dlp took too long. Try again.');
    throw Object.assign(new YtdlpError(e.stderr || e.message), { stderr: e.stderr ?? '' });
  }
}
