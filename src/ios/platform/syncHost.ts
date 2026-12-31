// iPad side of the sync engine's host, over ICloudPlugin.swift. The device id
// and the on/off switch live in UserDefaults, outside the database, so
// restoring a backup never copies them.

import type { SyncHost } from '../../core/sync/engine';
import { icloudFolder } from './icloudFolder';
import { ICloud } from './plugins';

export function iosSyncHost(): SyncHost {
  let counter = 0;
  return {
    folder: icloudFolder,
    device: 'ipad',
    async localGet(key) {
      return (await ICloud.localGet({ key })).value;
    },
    async localSet(key, value) {
      await ICloud.localSet({ key, value });
    },
    async tempFile(name) {
      const { temp } = await ICloud.paths();
      counter += 1;
      return `${temp}/${Date.now()}-${counter}-${name}`;
    },
    async discard(path) {
      await ICloud.discard({ path });
    },
    async backupDir() {
      return (await ICloud.paths()).backups;
    },
  };
}
