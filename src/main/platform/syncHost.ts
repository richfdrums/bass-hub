// Mac side of the sync engine's host: the iCloud folder, plus small values kept
// in a file beside the database (not in it, so restoring a backup never copies
// the device id or the on/off switch).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SyncHost } from '../../core/sync/engine';
import { icloudFolder } from './icloudFolder';

export function macSyncHost(userData: string): SyncHost {
  const file = path.join(userData, 'sync-local.json');
  const scratch = path.join(os.tmpdir(), `bass-hub-sync-${process.pid}`);
  let counter = 0;

  const read = (): Record<string, string> => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
  };

  return {
    folder: icloudFolder,
    device: 'mac',
    async localGet(key) {
      return read()[key] ?? null;
    },
    async localSet(key, value) {
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...read(), [key]: value }));
    },
    async tempFile(name) {
      fs.mkdirSync(scratch, { recursive: true });
      counter += 1;
      return path.join(scratch, `${Date.now()}-${counter}-${name}`);
    },
    async discard(p) {
      fs.rmSync(p, { force: true });
    },
    async backupDir() {
      const dir = path.join(userData, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    },
  };
}
