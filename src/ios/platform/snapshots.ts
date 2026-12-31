// iPad implementation of SnapshotApi: native picker/share around the
// SnapshotPlugin, shaped like the rest of window.fishingApi.

import { Share } from '@capacitor/share';
import { Snapshot } from './plugins';
import { initSchema } from '../../core/db';
import { dumpChats, mergeChats } from '../../core/ask/store';
import type { Sync } from '../../core/sync/engine';
import type { FileResult, PickSnapshotResult, SnapshotApi } from '../../shared/api';

const describe = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export const createSnapshots = (sync: Sync): SnapshotApi => ({
  async exportSnapshot(): Promise<FileResult> {
    try {
      const { path } = await Snapshot.exportSnapshot();
      // Share sheet: iCloud Drive, AirDrop, Files — whatever the user picks.
      await Share.share({
        title: 'Bass Hub snapshot',
        url: `file://${path}`,
      });
      return { success: true, path };
    } catch (err) {
      return { success: false, error: describe(err) };
    }
  },

  async pickSnapshot(): Promise<PickSnapshotResult> {
    try {
      return await Snapshot.pick();
    } catch (err) {
      return { status: 'error', error: describe(err) };
    }
  },

  async applySnapshot(path: string): Promise<FileResult> {
    try {
      // Ask AI chats are merged, not replaced: each device keeps its own and
      // gains the snapshot's. The schema runs first, since an older snapshot
      // may not have the chat tables yet.
      // With sync on, sync.restore makes the snapshot the current version on
      // both devices; with it off this is the plain replace it always was.
      await sync.restore(async () => {
        const chats = await dumpChats();
        await Snapshot.replace({ path });
        await initSchema();
        await mergeChats(chats);
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: describe(err) };
    }
  },
});
