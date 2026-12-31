// Mac implementation of CloudFolder: the app's iCloud Drive folder, reached as
// plain files under ~/Library/Mobile Documents. The container belongs to the
// iPad app (`iCloud.com.richfredericks.basshub`); the Mac has no entitlement for
// it and doesn't need one for ordinary file access.
//
// Not read through the iCloud APIs, so two things are done by hand: a file
// that isn't downloaded is a "dataless" placeholder (see `isDataless`) and is
// fetched with `brctl download`, and changes are noticed with fs.watch plus a
// slow poll, since FSEvents can miss changes made by the iCloud daemon.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CloudFile, CloudFolder, CloudStatus } from '../../core/cloudFolder';

const CONTAINER = 'iCloud~com~richfredericks~basshub';
/** st_flags bit for a file whose contents are still in iCloud (SF_DATALESS). */
const SF_DATALESS = 0x40000000;
const POLL_MS = 30_000;

/**
 * BASSHUB_SYNC_FOLDER points the app at an ordinary folder instead of iCloud.
 * It is how two test copies of the app sync with each other without touching
 * the real iCloud folder.
 */
const override = () => process.env.BASSHUB_SYNC_FOLDER || null;

export function cloudFolderPath(): string {
  return override() ?? path.join(os.homedir(), 'Library', 'Mobile Documents', CONTAINER, 'Documents');
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
  });
}

/** Whether the file is a placeholder: it has a size, but no bytes on this Mac. */
async function isDataless(file: string): Promise<boolean> {
  const flags = Number((await run('/usr/bin/stat', ['-f', '%f', file])).trim());
  return (flags & SF_DATALESS) !== 0;
}

function resolveInside(rel: string): string {
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.includes('..') || rel.startsWith('/')) throw new Error(`Not a path inside the iCloud folder: ${rel}`);
  return path.join(cloudFolderPath(), ...parts);
}

async function describe(dir: string, name: string, rel: string): Promise<CloudFile | null> {
  // Older systems show a placeholder as a hidden ".name.icloud" stub instead.
  const stub = name.startsWith('.') && name.endsWith('.icloud');
  if (name.startsWith('.') && !stub) return null;
  const real = stub ? name.slice(1, -'.icloud'.length) : name;
  const full = path.join(dir, name);
  const stat = await fs.promises.stat(full);
  if (stat.isDirectory()) return null;
  return {
    path: rel ? `${rel}/${real}` : real,
    size: stub ? null : stat.size,
    modified: stat.mtimeMs,
    downloaded: !stub && !(await isDataless(full)),
  };
}

async function listDir(rel: string): Promise<CloudFile[]> {
  const dir = rel ? resolveInside(rel) : cloudFolderPath();
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const files = await Promise.all(names.map((name) => describe(dir, name, rel)));
  return files.filter((f): f is CloudFile => f !== null).sort((a, b) => a.path.localeCompare(b.path));
}

/** Files at the top and one level down: where the per-device copies will live. */
async function listAll(): Promise<CloudFile[]> {
  const top = await listDir('');
  const names = await fs.promises.readdir(cloudFolderPath(), { withFileTypes: true });
  const nested = await Promise.all(names.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => listDir(e.name)));
  return [...top, ...nested.flat()].sort((a, b) => a.path.localeCompare(b.path));
}

export const icloudFolder: CloudFolder = {
  async status(): Promise<CloudStatus> {
    const folder = cloudFolderPath();
    try {
      if (!override()) await fs.promises.access(path.dirname(folder));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return {
        available: false,
        reason:
          code === 'ENOENT'
            ? "The app's iCloud folder isn't on this Mac. iCloud Drive may be off, or the iPad hasn't created it yet."
            : `The iCloud folder can't be opened (${code}). Check System Settings, Privacy & Security.`,
      };
    }
    await fs.promises.mkdir(folder, { recursive: true });
    return { available: true, path: folder };
  },

  list: (dir = '') => listDir(dir),

  async download(rel) {
    const file = resolveInside(rel);
    if (!(await isDataless(file).catch(() => false))) return;
    await run('/usr/bin/brctl', ['download', file]);
    const deadline = Date.now() + 60_000;
    while (await isDataless(file)) {
      if (Date.now() > deadline) throw new Error(`iCloud didn't finish downloading ${rel} in time.`);
      await new Promise((r) => setTimeout(r, 250));
    }
  },

  async fetch(rel) {
    await icloudFolder.download(rel);
    const tmp = path.join(os.tmpdir(), `icloud-${process.pid}-${Date.now()}-${path.basename(rel)}`);
    await fs.promises.copyFile(resolveInside(rel), tmp);
    return tmp;
  },

  async put(rel, source) {
    const target = resolveInside(rel);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    // Staged outside the folder, so iCloud never uploads a half-written file,
    // then renamed into place. Both are on the same volume, so it is atomic.
    const staged = path.join(os.tmpdir(), `icloud-put-${process.pid}-${Date.now()}`);
    await fs.promises.copyFile(source, staged);
    try {
      await fs.promises.rename(staged, target);
    } catch (err) {
      await fs.promises.rm(staged, { force: true });
      throw err;
    }
  },

  async remove(rel) {
    await fs.promises.rm(resolveInside(rel), { force: true });
  },

  async watch(listener) {
    const folder = cloudFolderPath();
    await fs.promises.mkdir(folder, { recursive: true });
    let timer: NodeJS.Timeout | null = null;
    let last = '';
    const report = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        timer = null;
        try {
          const files = await listAll();
          // Skip a poll that found nothing new.
          const key = JSON.stringify(files);
          if (key === last) return;
          last = key;
          listener(files);
        } catch {
          // The folder may be mid-change; the next event or poll tries again.
        }
      }, 500);
    };
    const watcher = fs.watch(folder, { recursive: true }, report);
    const poll = setInterval(report, POLL_MS);
    report();
    return () => {
      watcher.close();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  },
};
