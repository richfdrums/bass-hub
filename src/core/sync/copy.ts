// The outgoing copy: a new SQLite file holding only what tables.ts lists, plus
// a small `meta` table. It is built by creating those tables in a fresh file,
// never by deleting from a full copy: a deleted value can survive in SQLite's
// free pages, and the Google Maps key must not be anywhere in this file.

import type { SqlDatabase } from '../platform';
import { nowIso } from '../clock';
import {
  CHAT_COLUMNS,
  ITEM_TABLES,
  ITEM_TABLE_NAMES,
  KB_TABLES,
  SHARED_SETTINGS,
  SYNC_SCHEMA_VERSION,
  sqlString,
} from './tables';

export interface CopyInfo {
  deviceId: string;
  /** What the other device calls this one, e.g. "Mac". Kept generic on purpose. */
  name: string;
  device: 'mac' | 'ipad';
}

/**
 * At the top of the iCloud folder, never in a subfolder: when two devices both
 * create a folder of the same name, iCloud renames one ("devices 2"), and the
 * copy in it is lost to the other device.
 */
export const copyPathFor = (deviceId: string) => `device-${deviceId}.db`;

/** Only the Mac writes the Knowledge Base, so only its copy carries it. */
export const copyIncludesKb = (device: 'mac' | 'ipad') => device === 'mac';

/**
 * Writes the copy to `outPath` (a path that doesn't exist yet) and marks the
 * database as published up to what it contained, in the same transaction, so a
 * change made a moment later is never lost. Returns the mark it replaced, to
 * put back if the file can't be uploaded.
 */
export async function buildCopy(db: SqlDatabase, outPath: string, info: CopyInfo): Promise<{ previousPublished: string }> {
  const previous = await db.get<{ value: string }>("SELECT value FROM sync_state WHERE key = 'published'");
  const previousPublished = previous?.value ?? '0';

  const tables: string[] = [];
  for (const name of ITEM_TABLE_NAMES) {
    const cols = ['uid', ...ITEM_TABLES[name].columns, 'updated_at', 'deleted_at'];
    tables.push(`CREATE TABLE out.${name} AS SELECT ${cols.join(', ')} FROM main.${name};`);
  }
  const shared = SHARED_SETTINGS.map(sqlString).join(', ');
  tables.push(
    `CREATE TABLE out.settings AS SELECT key, value, updated_at FROM main.settings WHERE key IN (${shared});`
  );
  for (const [name, cols] of Object.entries(CHAT_COLUMNS)) {
    tables.push(`CREATE TABLE out.${name} AS SELECT ${cols.join(', ')} FROM main.${name};`);
  }
  if (copyIncludesKb(info.device)) {
    for (const name of [...KB_TABLES].reverse()) tables.push(`CREATE TABLE out.${name} AS SELECT * FROM main.${name};`);
  }

  const meta = [
    ['schema_version', sqlString(String(SYNC_SCHEMA_VERSION))],
    ['device_id', sqlString(info.deviceId)],
    ['name', sqlString(info.name)],
    ['platform', sqlString(info.device)],
    ['written_at', sqlString(nowIso())],
    ['kb_rev', "(SELECT value FROM main.sync_state WHERE key = 'kb_rev')"],
    ['restore_id', "(SELECT value FROM main.sync_state WHERE key = 'restore_id')"],
  ]
    .map(([key, value]) => `INSERT INTO out.meta (key, value) VALUES (${sqlString(key)}, ${value});`)
    .join('\n');

  await db.exec(`ATTACH DATABASE ${sqlString(outPath)} AS out`);
  try {
    // One exec: nothing can slip in between the statements.
    await db.exec(`
      BEGIN;
      CREATE TABLE out.meta (key TEXT PRIMARY KEY, value TEXT);
      ${tables.join('\n')}
      ${meta}
      UPDATE main.sync_state SET value = (SELECT value FROM main.sync_state WHERE key = 'changes') WHERE key = 'published';
      COMMIT;
    `);
    await db.exec(`PRAGMA out.user_version = ${SYNC_SCHEMA_VERSION}`);
  } catch (err) {
    await db.exec('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await db.exec('DETACH DATABASE out').catch(() => {});
  }
  return { previousPublished };
}
