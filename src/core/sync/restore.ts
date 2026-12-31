// "Restore everywhere". With sync on, restoring a backup makes it the current
// version on both devices: every restored item is stamped now, so it beats
// whatever the other device holds, and items that were here but aren't in the
// backup get delete markers, so the other device drops them too.

import type { SqlDatabase } from '../platform';
import { nowIso } from '../clock';
import { ITEM_TABLE_NAMES, SHARED_SETTINGS, type ItemTable, sqlString } from './tables';

export type LiveUids = Record<ItemTable, string[]>;

/** What is on this device before the file is replaced. Deleted items are already markers. */
export async function liveUids(db: SqlDatabase): Promise<LiveUids> {
  const out = {} as LiveUids;
  for (const table of ITEM_TABLE_NAMES) {
    const rows = await db.all<{ uid: string }>(`SELECT uid FROM ${table} WHERE deleted_at IS NULL`);
    out[table] = rows.map((r) => r.uid);
  }
  return out;
}

// A delete marker only needs the columns that can't be empty.
const MARKER_INSERT: Record<ItemTable, (uid: string, at: string) => string> = {
  gear: (uid, at) => `INSERT OR IGNORE INTO gear (uid, category, updated_at, deleted_at) VALUES (${sqlString(uid)}, '', '${at}', '${at}');`,
  trips: (uid, at) => `INSERT OR IGNORE INTO trips (uid, location, updated_at, deleted_at) VALUES (${sqlString(uid)}, '', '${at}', '${at}');`,
  quick_links: (uid, at) =>
    `INSERT OR IGNORE INTO quick_links (uid, title, url, updated_at, deleted_at) VALUES (${sqlString(uid)}, '', '', '${at}', '${at}');`,
};

/**
 * Runs after the backup has been put in place and migrated. One exec, so
 * nothing else writes in between. Returns how many items were marked deleted.
 */
export async function stampRestore(db: SqlDatabase, before: LiveUids, restoreId: string): Promise<{ removed: number }> {
  const at = nowIso();
  const shared = SHARED_SETTINGS.map(sqlString).join(', ');
  let removed = 0;
  const statements: string[] = [];
  for (const table of ITEM_TABLE_NAMES) {
    const kept = new Set((await db.all<{ uid: string }>(`SELECT uid FROM ${table}`)).map((r) => r.uid));
    statements.push(`UPDATE ${table} SET updated_at = '${at}';`);
    for (const uid of before[table]) {
      if (kept.has(uid)) continue;
      removed += 1;
      statements.push(MARKER_INSERT[table](uid, at));
    }
  }
  await db.exec(`
    BEGIN;
    ${statements.join('\n')}
    UPDATE settings SET updated_at = '${at}' WHERE key IN (${shared});
    UPDATE sync_state SET value = '0' WHERE key = 'merging';
    UPDATE sync_state SET value = ${sqlString(restoreId)} WHERE key = 'restore_id';
    UPDATE sync_state SET value = '${Date.now()}' WHERE key = 'kb_rev';
    UPDATE sync_state SET value = CAST(value AS INTEGER) + 1 WHERE key = 'changes';
    COMMIT;`);
  return { removed };
}
