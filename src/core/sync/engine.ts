// The sync loop, the same on both devices. It knows nothing about iCloud or
// Electron: the shell gives it a SyncHost.
//
// Each device writes only `device-<its id>.db` and merges the others'. It
// publishes when it has changes (a few seconds after they stop, and when the
// app goes to the background or quits), and looks for incoming copies at
// launch, on coming to the front, and when the folder changes. A merge never
// causes a publish (see triggers.ts), so two devices can't set each other off.

import type { CloudFile, CloudFolder } from '../cloudFolder';
import type { SyncPeer, SyncStatus } from '../../shared/sync';
import { nowIso } from '../clock';
import { platform } from '../platform';
import { buildCopy, copyPathFor } from './copy';
import { mergeCopy, type CopyMeta } from './merge';
import { liveUids, stampRestore } from './restore';
import { sqlString } from './tables';

export interface SyncHost {
  folder: CloudFolder;
  device: 'mac' | 'ipad';
  /** Small values kept outside the database, so restoring a file never copies them. */
  localGet(key: string): Promise<string | null>;
  localSet(key: string, value: string): Promise<void>;
  /** A path for a scratch file nothing else uses. */
  tempFile(name: string): Promise<string>;
  discard(path: string): Promise<void>;
  /** Where backups live: the ones rolling backups never prune go here too. */
  backupDir(): Promise<string>;
}

interface PeerState {
  name: string;
  writtenAt: string | null;
  /** modified:size of the copy last merged, so an unchanged file is skipped. */
  seen?: string;
  kbSeen?: string;
  restoreSeen?: string;
  problem?: string | null;
}

const DEVICE_NAME = { mac: 'Mac', ipad: 'iPad' } as const;
const QUIET_MS = 3000;
const TICK_MS = 1500;
const RETRY_MS = 30_000;
const COPY_FILE = /^device-([^/]+)\.db$/;

/** `loop: false` leaves out the timer that publishes on its own; tests drive it by hand. */
export function createSync(host: SyncHost, options: { loop?: boolean } = {}) {
  const own = DEVICE_NAME[host.device];
  const db = () => platform().db;

  let enabled = false;
  let unwatch: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let working = false;
  let problem: string | null = null;
  let lastSynced: string | null = null;
  let peers: Record<string, PeerState> = {};
  let idCache: string | null = null;
  let lastChanges: string | null = null;
  let lastChangeAt = 0;
  let lastAttempt = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const statusListeners = new Set<(s: SyncStatus) => void>();
  const dataListeners = new Set<() => void>();

  // One thing at a time: a merge, an upload or a restore.
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  }

  async function deviceId(): Promise<string> {
    if (idCache) return idCache;
    let id = await host.localGet('deviceId');
    if (!id) {
      id = crypto.randomUUID();
      await host.localSet('deviceId', id);
    }
    return (idCache = id);
  }

  async function savePeers(): Promise<void> {
    await host.localSet('peers', JSON.stringify(peers));
  }

  async function counters(): Promise<{ changes: string; published: string }> {
    const rows = await db().all<{ key: string; value: string }>(
      "SELECT key, value FROM sync_state WHERE key IN ('changes', 'published')"
    );
    const get = (k: string) => rows.find((r) => r.key === k)?.value ?? '0';
    return { changes: get('changes'), published: get('published') };
  }

  async function status(): Promise<SyncStatus> {
    let pending = false;
    try {
      const { changes, published } = await counters();
      pending = changes !== published;
    } catch {
      // The database is closed for a restore; the next status says.
    }
    const list: SyncPeer[] = Object.values(peers).map((p) => ({
      name: p.name,
      writtenAt: p.writtenAt,
      problem: p.problem ?? null,
    }));
    const peerProblem = list.find((p) => p.problem)?.problem ?? null;
    const shown = problem ?? peerProblem;
    return {
      enabled,
      state: !enabled ? 'off' : working ? 'working' : shown ? 'problem' : 'idle',
      lastSynced,
      pending,
      peers: list,
      problem: enabled ? shown : null,
      device: host.device,
    };
  }

  async function emit(): Promise<void> {
    const s = await status();
    statusListeners.forEach((l) => l(s));
  }

  async function busy<T>(fn: () => Promise<T>): Promise<T> {
    working = true;
    void emit();
    try {
      return await fn();
    } finally {
      working = false;
      void emit();
    }
  }

  /** Makes sure the folder can be used and is being watched. False means the card says why. */
  async function connect(): Promise<boolean> {
    let folder;
    try {
      folder = await host.folder.status();
    } catch (err) {
      folder = { available: false as const, reason: err instanceof Error ? err.message : String(err) };
    }
    if (!folder.available) {
      problem = folder.reason;
      return false;
    }
    problem = null;
    if (!unwatch) {
      try {
        unwatch = await host.folder.watch((files) => void onFiles(files));
      } catch (err) {
        problem = `Couldn't watch the iCloud folder: ${err instanceof Error ? err.message : String(err)}`;
        return false;
      }
    }
    return true;
  }

  function onFiles(files: CloudFile[]): Promise<void> {
    if (!enabled) return Promise.resolve();
    return exclusive(() => busy(() => mergeAll(files))).catch((err) => console.error('[sync] merge failed:', err));
  }

  async function keepBackup(reason: string): Promise<void> {
    const dir = await host.backupDir();
    const stamp = nowIso().replace(/[:.]/g, '-');
    await db().exec(`VACUUM INTO ${sqlString(`${dir}/keep-${reason}-${stamp}.db`)}`);
  }

  /** Merges every other device's copy that is new since the last time. */
  async function mergeAll(files: CloudFile[], force = false): Promise<void> {
    const mine = await deviceId();
    let changed = false;
    for (const file of files) {
      const match = COPY_FILE.exec(file.path);
      if (!match || match[1] === mine) continue;
      const id = match[1];
      const key = `${file.modified}:${file.size}`;
      if (!force && peers[id]?.seen === key) continue;
      if (await mergeOne(id, file, key)) changed = true;
    }
    lastSynced = nowIso();
    await host.localSet('lastSynced', lastSynced);
    if (changed) dataListeners.forEach((l) => l());
  }

  /** True if the merge changed anything here. */
  async function mergeOne(id: string, file: CloudFile, key: string): Promise<boolean> {
    const peer: PeerState = peers[id] ?? { name: 'Other device', writtenAt: null };
    peers[id] = peer;
    let local: string | null = null;
    try {
      local = await host.folder.fetch(file.path);
      const result = await mergeCopy(db(), local, {
        takeKb: (meta) => host.device === 'ipad' && meta.platform === 'mac' && meta.kb_rev !== peer.kbSeen,
        beforeMerge: async (meta) => {
          // Another device restored a backup: this one may lose items, so it keeps what it had.
          if (meta.restore_id && meta.restore_id !== peer.restoreSeen) await keepBackup('before-restore-elsewhere');
        },
      });
      if (result.status === 'skipped') {
        const who = result.meta?.name ?? peer.name;
        if (result.meta?.name) peer.name = result.meta.name;
        peer.seen = key;
        peer.problem =
          result.reason === 'newer-version'
            ? `The ${who}'s copy was written by a newer Bass Hub. Update Bass Hub on this ${own} to sync with it.`
            : `The ${who}'s copy in iCloud can't be read. It will be tried again when it changes.`;
        await savePeers();
        return false;
      }
      peer.name = result.meta.name ?? peer.name;
      peer.writtenAt = result.meta.written_at ?? null;
      peer.seen = key;
      peer.problem = null;
      peer.restoreSeen = result.meta.restore_id ?? '';
      if (result.tookKb) peer.kbSeen = result.meta.kb_rev;
      await savePeers();
      return result.changed > 0;
    } catch (err) {
      // Leave `seen` alone so the next check tries again.
      peer.problem = `Couldn't merge the ${peer.name}'s copy: ${err instanceof Error ? err.message : String(err)}`;
      await savePeers().catch(() => undefined);
      console.error('[sync] merge failed:', err);
      return false;
    } finally {
      if (local) await host.discard(local).catch(() => undefined);
    }
  }

  /** Writes this device's copy if it has changes (or `force`). */
  async function publish(force = false): Promise<void> {
    const { changes, published } = await counters();
    if (!force && changes === published) return;
    if (!(await connect())) return;
    const mine = await deviceId();
    const out = await host.tempFile(`out-${mine}.db`);
    try {
      const { previousPublished } = await buildCopy(db(), out, { deviceId: mine, name: own, device: host.device });
      try {
        await host.folder.put(copyPathFor(mine), out);
      } catch (err) {
        // Not uploaded: mark it as still to do.
        await db().run("UPDATE sync_state SET value = ? WHERE key = 'published'", [previousPublished]);
        throw err;
      }
      await host.localSet('lastPublished', nowIso());
    } finally {
      await host.discard(out).catch(() => undefined);
    }
  }

  async function tick(): Promise<void> {
    if (!enabled) return;
    if (!unwatch && Date.now() - lastAttempt > RETRY_MS) {
      lastAttempt = Date.now();
      await exclusive(async () => {
        if (await connect()) await mergeAll(await host.folder.list());
        await emit();
      }).catch(() => undefined);
    }
    let counts;
    try {
      counts = await counters();
    } catch {
      return;
    }
    if (counts.changes === counts.published) {
      lastChanges = counts.changes;
      return;
    }
    if (counts.changes !== lastChanges) {
      lastChanges = counts.changes;
      lastChangeAt = Date.now();
      void emit();
      return;
    }
    if (Date.now() - lastChangeAt < QUIET_MS) return;
    lastChangeAt = Date.now() + RETRY_MS; // if the upload fails, don't try every tick
    await exclusive(() => busy(() => publish())).catch(async (err) => {
      problem = `Couldn't upload to iCloud: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[sync] publish failed:', err);
    });
  }

  function startLoop(): void {
    if (options.loop === false) return;
    if (!timer) timer = setInterval(() => void tick(), TICK_MS);
  }

  async function syncNowInner(force: boolean): Promise<void> {
    if (!(await connect())) return;
    const files = await host.folder.list();
    await mergeAll(files, force);
    // If this device's copy isn't there (never written, moved or deleted), write it again.
    const own = copyPathFor(await deviceId());
    await publish(!files.some((f) => f.path === own));
  }

  const api = {
    /** At launch: reads the saved switch and, if on, starts. */
    async start(): Promise<void> {
      enabled = (await host.localGet('enabled')) === '1';
      lastSynced = await host.localGet('lastSynced');
      try {
        peers = JSON.parse((await host.localGet('peers')) ?? '{}');
      } catch {
        peers = {};
      }
      if (!enabled) return;
      startLoop();
      await exclusive(() => busy(() => syncNowInner(false))).catch((err) => {
        problem = problem ?? `Sync stopped: ${err instanceof Error ? err.message : String(err)}`;
      });
    },

    status,

    async setEnabled(on: boolean): Promise<SyncStatus> {
      if (on === enabled) return status();
      if (on) {
        // The first sync can add or change a lot: keep a backup the rolling ones never delete.
        await exclusive(() => keepBackup('before-sync'));
        await host.localSet('enabled', '1');
        enabled = true;
        // This device has never published: do it now, whatever the counters say.
        await db().run("UPDATE sync_state SET value = CAST(value AS INTEGER) + 1 WHERE key = 'changes'");
        startLoop();
        await exclusive(() => busy(() => syncNowInner(true))).catch((err) => {
          problem = problem ?? `Sync stopped: ${err instanceof Error ? err.message : String(err)}`;
        });
      } else {
        await host.localSet('enabled', '0');
        enabled = false;
        unwatch?.();
        unwatch = null;
        if (timer) clearInterval(timer);
        timer = null;
        problem = null;
      }
      await emit();
      return status();
    },

    async syncNow(): Promise<SyncStatus> {
      if (!enabled) return status();
      await exclusive(() => busy(() => syncNowInner(true))).catch((err) => {
        problem = `Couldn't sync: ${err instanceof Error ? err.message : String(err)}`;
      });
      await emit();
      return status();
    },

    /** The app came to the front. */
    async onForeground(): Promise<void> {
      if (!enabled) return;
      await exclusive(() => busy(() => syncNowInner(false))).catch((err) => console.error('[sync]', err));
    },

    /** The app is going to the background or quitting: upload what is waiting. */
    async flush(): Promise<void> {
      if (!enabled) return;
      await exclusive(() => busy(() => publish())).catch((err) => console.error('[sync] flush failed:', err));
    },

    /**
     * Runs a restore. With sync on it makes the backup the current version on
     * both devices: first catches up with the other device, keeps a backup of
     * what is here, remembers what is here, lets `replace` put the backup in
     * place (closing and reopening the database, and keeping the chats), and
     * then stamps everything now.
     */
    async restore(replace: () => Promise<void>): Promise<void> {
      if (!enabled) {
        await replace();
        return;
      }
      await exclusive(async () => {
        await syncNowInner(true).catch((err) => console.error('[sync] catch-up before restore failed:', err));
        await keepBackup('before-restore');
        const before = await liveUids(db());
        await replace();
        await stampRestore(db(), before, crypto.randomUUID());
        // The Mac's Knowledge Base replaces this iPad's again at the next sync.
        for (const p of Object.values(peers)) p.kbSeen = undefined;
        await savePeers();
        dataListeners.forEach((l) => l());
      });
    },

    isEnabled: () => enabled,

    onStatus(listener: (s: SyncStatus) => void): () => void {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onDataChanged(listener: () => void): () => void {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },

    /** Tests and shutdown. */
    stop(): void {
      unwatch?.();
      unwatch = null;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return api;
}

export type Sync = ReturnType<typeof createSync>;
export type { CopyMeta };
