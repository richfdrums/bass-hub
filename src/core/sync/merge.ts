// Merging another device's copy into the open database. The whole merge is one
// `exec` string (BEGIN ... COMMIT), which no other write can interleave with:
// db.transaction() awaits between statements, so a write could slip in there,
// and on the iPad every statement is a trip over the bridge.

import type { SqlDatabase } from '../platform';
import {
  CHAT_COLUMNS,
  ITEM_TABLES,
  ITEM_TABLE_NAMES,
  KB_TABLES,
  SHARED_SETTINGS,
  SYNC_SCHEMA_VERSION,
  sqlString,
} from './tables';

export type CopyMeta = Record<string, string>;

export type MergeResult =
  | { status: 'merged'; changed: number; meta: CopyMeta; tookKb: boolean }
  | { status: 'skipped'; reason: 'unreadable' | 'newer-version' | 'not-a-copy'; meta?: CopyMeta; version?: number };

export interface MergeOptions {
  /** Whether to replace the Knowledge Base from this copy. Only an iPad, from a Mac's copy. */
  takeKb(meta: CopyMeta): boolean;
  /** Called after the checks and before anything changes, e.g. to keep a backup. */
  beforeMerge?(meta: CopyMeta): Promise<void>;
}

const names = (rows: { name: string }[]) => rows.map((r) => r.name);

async function sharedColumns(db: SqlDatabase, table: string): Promise<string[]> {
  const mine = names(await db.all<{ name: string }>(`PRAGMA main.table_info(${table})`));
  const theirs = names(await db.all<{ name: string }>(`PRAGMA incoming.table_info(${table})`));
  return mine.filter((c) => theirs.includes(c));
}

function itemMerge(table: keyof typeof ITEM_TABLES): string {
  // image_path and the local numeric id are not in this list, so a merge never touches them.
  const cols = ['uid', ...ITEM_TABLES[table].columns, 'updated_at', 'deleted_at'];
  const update = cols.filter((c) => c !== 'uid').map((c) => `${c} = excluded.${c}`);
  return `
    INSERT INTO main.${table} (${cols.join(', ')})
    SELECT ${cols.join(', ')} FROM incoming.${table} WHERE true
    ON CONFLICT(uid) DO UPDATE SET ${update.join(', ')}
    WHERE excluded.updated_at > COALESCE(${table}.updated_at, '');`;
}

function chatMerge(): string {
  const chats = CHAT_COLUMNS.ask_chats;
  const messages = CHAT_COLUMNS.ask_messages;
  return `
    INSERT INTO main.ask_chats (${chats.join(', ')})
    SELECT ${chats.join(', ')} FROM incoming.ask_chats WHERE true
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title, focus = excluded.focus,
      updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    WHERE excluded.updated_at > ask_chats.updated_at;
    INSERT OR IGNORE INTO main.ask_messages (${messages.join(', ')})
    SELECT ${messages.join(', ')} FROM incoming.ask_messages;
    DELETE FROM main.ask_messages WHERE chat_id IN (SELECT id FROM main.ask_chats WHERE deleted_at IS NOT NULL);`;
}

function settingsMerge(): string {
  const shared = SHARED_SETTINGS.map(sqlString).join(', ');
  return `
    INSERT INTO main.settings (key, value, updated_at)
    SELECT key, value, updated_at FROM incoming.settings WHERE key IN (${shared})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    WHERE excluded.updated_at > COALESCE(settings.updated_at, '');`;
}

/** Replaces the Knowledge Base with the copy's, ids included. Children go first, parents come first. */
function kbReplace(columns: Record<string, string[]>): string {
  const clear = [...KB_TABLES].map((t) => `DELETE FROM main.${t};`).join('\n');
  const fill = [...KB_TABLES]
    .reverse()
    .map((t) => `INSERT INTO main.${t} (${columns[t].join(', ')}) SELECT ${columns[t].join(', ')} FROM incoming.${t};`)
    .join('\n');
  // The triggers keep kb_search right as rows go and come; clearing it first
  // leaves nothing stale behind if it had drifted.
  return `${clear}\nDELETE FROM main.kb_search;\n${fill}`;
}

/** Merges the copy at `path`, or says why it was skipped. Never throws for a bad copy. */
export async function mergeCopy(db: SqlDatabase, path: string, options: MergeOptions): Promise<MergeResult> {
  try {
    await db.exec(`ATTACH DATABASE ${sqlString(path)} AS incoming`);
  } catch {
    return { status: 'skipped', reason: 'unreadable' }; // not even a database file
  }
  try {
    let integrity: string | undefined;
    try {
      integrity = (await db.get<Record<string, string>>('PRAGMA incoming.integrity_check'))?.integrity_check;
    } catch {
      integrity = undefined;
    }
    if (integrity !== 'ok') return { status: 'skipped', reason: 'unreadable' };

    const hasMeta = await db.get("SELECT 1 AS x FROM incoming.sqlite_master WHERE type = 'table' AND name = 'meta'");
    if (!hasMeta) return { status: 'skipped', reason: 'not-a-copy' };
    const meta: CopyMeta = {};
    for (const row of await db.all<{ key: string; value: string }>('SELECT key, value FROM incoming.meta')) {
      meta[row.key] = row.value;
    }
    const version = Number(meta.schema_version);
    if (!Number.isFinite(version) || version < 1) return { status: 'skipped', reason: 'not-a-copy', meta };
    if (version > SYNC_SCHEMA_VERSION) return { status: 'skipped', reason: 'newer-version', meta, version };

    const takeKb = options.takeKb(meta);
    let kbColumns: Record<string, string[]> | null = null;
    if (takeKb) {
      kbColumns = {};
      for (const table of KB_TABLES) kbColumns[table] = await sharedColumns(db, table);
    }

    await options.beforeMerge?.(meta);

    const sql = `
      CREATE TEMP TABLE IF NOT EXISTS sync_merge (before INTEGER, after INTEGER);
      BEGIN IMMEDIATE;
      UPDATE main.sync_state SET value = '1' WHERE key = 'merging';
      DELETE FROM temp.sync_merge;
      INSERT INTO temp.sync_merge (before) VALUES (total_changes() + 1);
      ${ITEM_TABLE_NAMES.map(itemMerge).join('\n')}
      ${settingsMerge()}
      ${chatMerge()}
      ${kbColumns ? kbReplace(kbColumns) : ''}
      UPDATE temp.sync_merge SET after = total_changes();
      UPDATE main.sync_state SET value = '0' WHERE key = 'merging';
      COMMIT;`;
    try {
      await db.exec(sql);
    } catch (err) {
      await db.exec('ROLLBACK').catch(() => {});
      throw err;
    }
    const counted = await db.get<{ before: number; after: number }>('SELECT before, after FROM temp.sync_merge');
    return {
      status: 'merged',
      changed: counted ? counted.after - counted.before : 0,
      meta,
      tookKb: takeKb,
    };
  } finally {
    await db.exec('DETACH DATABASE incoming').catch(() => {});
  }
}
