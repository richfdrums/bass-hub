// Change tracking. `sync_state.changes` goes up whenever a synced table is
// written, and `published` says how far the last outgoing copy got, so a
// device publishes only when the two differ. A merge sets `merging` for its
// whole transaction: the triggers stay quiet, which is what stops two devices
// from answering each other forever.

import { KB_TABLES, SHARED_SETTINGS, TRACKED_TABLES, sqlString } from './tables';

export const SYNC_STATE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS sync_state (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  INSERT OR IGNORE INTO sync_state (key, value) VALUES
    ('changes', '0'), ('published', '0'), ('merging', '0'), ('kb_rev', '0'), ('restore_id', '');
`;

const idle = `(SELECT value FROM sync_state WHERE key = 'merging') = '0'`;
const bump = `UPDATE sync_state SET value = CAST(value AS INTEGER) + 1 WHERE key = 'changes';`;
const bumpKb = `UPDATE sync_state SET value = CAST(value AS INTEGER) + 1 WHERE key = 'kb_rev';`;

/** Dropped and recreated at every launch, so a changed list of shared settings takes effect. */
export function triggerSql(): string {
  const shared = SHARED_SETTINGS.map(sqlString).join(', ');
  const statements: string[] = [];
  for (const table of TRACKED_TABLES) {
    for (const [op, row] of [['INSERT', 'new'], ['UPDATE', 'new'], ['DELETE', 'old']] as const) {
      const name = `sync_${table}_${op.toLowerCase()}`;
      const only = table === 'settings' ? ` AND ${row}.key IN (${shared})` : '';
      const kb = (KB_TABLES as readonly string[]).includes(table) ? bumpKb : '';
      statements.push(
        `DROP TRIGGER IF EXISTS ${name};`,
        `CREATE TRIGGER ${name} AFTER ${op} ON ${table} WHEN ${idle}${only} BEGIN ${bump} ${kb} END;`
      );
    }
  }
  return statements.join('\n');
}
