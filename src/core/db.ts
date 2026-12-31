// SQLite store, shared by both shells. Async all the way down because the
// iOS binding is; the desktop adapter wraps better-sqlite3's sync API.

import { ASK_SCHEMA } from './ask/store';
import { KB_SCHEMA } from './kb/db';
import { platform } from './platform';
import { nowIso } from './clock';
import { gearColumns } from './gearColumns';
import { SYNC_STATE_SCHEMA, triggerSql } from './sync/triggers';
import type { GearItem, QuickLink, RunResult, Trip } from '../shared/api';

export { gearColumns };

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS gear (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    brand TEXT,
    model TEXT,
    description TEXT,
    image_path TEXT,
    image_url TEXT,
    color TEXT,
    url TEXT,
    is_wishlist INTEGER DEFAULT 0,
    count INTEGER DEFAULT 1,

    -- Rod Specific
    length TEXT,
    power TEXT,
    action TEXT,

    -- Reel Specific
    type TEXT,
    size TEXT,
    gear_ratio TEXT,

    -- Lure Specific
    lure_type TEXT,
    weight TEXT,

    -- Line Specific
    line_type TEXT,
    test TEXT,
    spool_size TEXT,

    -- Terminal Specific
    terminal_type TEXT,
    sub_type TEXT,
    terminal_size TEXT,
    terminal_weight TEXT,

    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location TEXT NOT NULL,
    lat REAL,
    lng REAL,
    start_date DATE,
    end_date DATE,
    notes TEXT,
    total_cost REAL DEFAULT 0,
    links TEXT,
    map_query TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS quick_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    category TEXT DEFAULT 'Other',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`;

/**
 * Adds a column to an existing table only if it isn't there yet. Idempotent,
 * unlike the ALTER TABLE ... try/catch this replaces, and it doesn't hide
 * unrelated errors.
 */
async function ensureColumn(table: string, column: string, declaration: string): Promise<void> {
  const columns = await platform().db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!columns.some((c) => c.name === column)) {
    await platform().db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
  }
}

/** Bumped whenever the schema changes in a way an older build cannot read. */
export const SCHEMA_VERSION = 2;

/**
 * Version 2 (sync): gear, trips and quick links get a permanent `uid`, an
 * `updated_at` and a `deleted_at` marker; settings get `updated_at`.
 *
 * Rows from before get a uid worked out from their table, old number and
 * created_at, so two devices that already share an item (the iPad was filled
 * from a Mac snapshot) compute the same uid and the first sync needs no
 * matching. They also get a fixed, old `updated_at`, a millisecond later on the
 * Mac, so where a shared item differs the Mac wins, and any real edit beats both.
 */
export const LEGACY_UPDATED_AT = { mac: '2020-01-01T00:00:00.002Z', ipad: '2020-01-01T00:00:00.001Z' } as const;

async function migrateToV2(): Promise<void> {
  const db = platform().db;
  const stamp = LEGACY_UPDATED_AT[platform().device];
  for (const table of ['gear', 'trips', 'quick_links']) {
    await ensureColumn(table, 'uid', 'TEXT');
    await ensureColumn(table, 'updated_at', 'TEXT');
    await ensureColumn(table, 'deleted_at', 'TEXT');
  }
  await ensureColumn('settings', 'updated_at', 'TEXT');

  const fill = ['gear', 'trips', 'quick_links']
    .map(
      (t) => `
      UPDATE ${t} SET uid = 'legacy:${t}:' || id || ':' || COALESCE(created_at, '') WHERE uid IS NULL;
      UPDATE ${t} SET updated_at = '${stamp}' WHERE updated_at IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS ${t}_uid ON ${t}(uid);`
    )
    .join('');
  await db.exec(`BEGIN; ${fill} UPDATE settings SET updated_at = '${stamp}' WHERE updated_at IS NULL; COMMIT;`);

  // A chat about a trip used to name the trip's number, which differs between
  // devices. It names the trip's uid now.
  const chats = await db.all<{ id: string; focus: string }>(
    `SELECT id, focus FROM ask_chats WHERE focus LIKE '%"trip"%'`
  );
  for (const chat of chats) {
    let focus: { kind?: string; id?: number; uid?: string };
    try {
      focus = JSON.parse(chat.focus);
    } catch {
      continue;
    }
    if (focus.kind !== 'trip' || focus.uid || typeof focus.id !== 'number') continue;
    const trip = await db.get<{ uid: string }>('SELECT uid FROM trips WHERE id = ?', [focus.id]);
    const { id: _old, ...rest } = focus;
    await db.run('UPDATE ask_chats SET focus = ? WHERE id = ?', [JSON.stringify({ ...rest, uid: trip?.uid ?? '' }), chat.id]);
  }
}

export async function initSchema(): Promise<void> {
  // Refuse a database written by a newer build instead of silently mangling it.
  const { user_version: version } = (await platform().db.get<{ user_version: number }>(
    'PRAGMA user_version'
  )) ?? { user_version: 0 };
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `This database was written by a newer version of Bass Hub (schema v${version}, ` +
        `this build understands v${SCHEMA_VERSION}). Update the app, or restore an older snapshot.`
    );
  }

  await platform().db.exec(SCHEMA);
  await platform().db.exec(KB_SCHEMA);
  await platform().db.exec(ASK_SCHEMA);

  // Columns added after v1 of the schema. Order matters only for readability.
  await ensureColumn('gear', 'count', 'INTEGER DEFAULT 1');
  await ensureColumn('gear', 'image_url', 'TEXT');
  await ensureColumn('trips', 'links', 'TEXT');
  await ensureColumn('trips', 'map_query', 'TEXT');
  await ensureColumn('quick_links', 'category', "TEXT DEFAULT 'Other'");
  // Knowledge base columns added after its tables first shipped.
  await ensureColumn('kb_sources', 'extraction', 'TEXT');
  await ensureColumn('kb_sources', 'usage', 'TEXT');
  await ensureColumn('kb_points', 'unsure', 'TEXT');
  await ensureColumn('kb_topics', 'article_usage', 'TEXT');
  await ensureColumn('kb_topics', 'previous_article_usage', 'TEXT');

  await migrateToV2();
  await platform().db.exec(SYNC_STATE_SCHEMA);
  await platform().db.exec(`BEGIN; ${triggerSql()} COMMIT;`);

  await platform().db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

const uid = (): string => crypto.randomUUID();

export const gear = {
  list: (): Promise<GearItem[]> =>
    platform().db.all<GearItem>('SELECT * FROM gear WHERE deleted_at IS NULL ORDER BY category, brand'),

  add: (item: Partial<GearItem>): Promise<RunResult> => {
    const present = gearColumns.filter((col) => item[col] !== undefined);
    const placeholders = ['?', '?', ...present.map(() => '?')].join(', ');
    const values = present.map((col) => item[col] as string | number | null);
    return platform().db.run(
      `INSERT INTO gear (uid, updated_at${present.map((c) => `, ${c}`).join('')}) VALUES (${placeholders})`,
      [uid(), nowIso(), ...values]
    );
  },

  update: (id: number, item: Partial<GearItem>): Promise<RunResult> => {
    const present = gearColumns.filter((col) => item[col] !== undefined);
    const setClause = [...present.map((col) => `${col} = ?`), 'updated_at = ?'].join(', ');
    const values = present.map((col) => item[col] as string | number | null);
    return platform().db.run(`UPDATE gear SET ${setClause} WHERE id = ?`, [...values, nowIso(), id]);
  },

  /** A marker, not a delete: the other device has to learn the item is gone. */
  remove: (id: number): Promise<RunResult> => {
    const at = nowIso();
    return platform().db.run(
      'UPDATE gear SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [at, at, id]
    );
  },
};

type TripRow = Omit<Trip, 'links'> & { links: string | null };

export const trips = {
  list: async (): Promise<Trip[]> => {
    const rows = await platform().db.all<TripRow>(
      'SELECT * FROM trips WHERE deleted_at IS NULL ORDER BY start_date ASC'
    );
    return rows.map((row) => ({ ...row, links: row.links ? JSON.parse(row.links) : [] }));
  },

  add: (trip: Partial<Trip>): Promise<RunResult> =>
    platform().db.run(
      `INSERT INTO trips (location, lat, lng, start_date, end_date, notes, total_cost, links, map_query, uid, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        trip.location ?? '',
        trip.lat ?? null,
        trip.lng ?? null,
        trip.start_date ?? null,
        trip.end_date ?? null,
        trip.notes ?? null,
        trip.total_cost ?? null,
        JSON.stringify(trip.links ?? []),
        trip.map_query ?? null,
        uid(),
        nowIso(),
      ]
    ),

  update: (id: number, trip: Partial<Trip>): Promise<RunResult> =>
    platform().db.run(
      `UPDATE trips SET location = ?, lat = ?, lng = ?, start_date = ?, end_date = ?,
         notes = ?, total_cost = ?, links = ?, map_query = ?, updated_at = ? WHERE id = ?`,
      [
        trip.location ?? '',
        trip.lat ?? null,
        trip.lng ?? null,
        trip.start_date ?? null,
        trip.end_date ?? null,
        trip.notes ?? null,
        trip.total_cost ?? null,
        JSON.stringify(trip.links ?? []),
        trip.map_query ?? null,
        nowIso(),
        id,
      ]
    ),

  remove: (id: number): Promise<RunResult> => {
    const at = nowIso();
    return platform().db.run(
      'UPDATE trips SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [at, at, id]
    );
  },
};

export const links = {
  list: (): Promise<QuickLink[]> =>
    platform().db.all<QuickLink>(
      'SELECT * FROM quick_links WHERE deleted_at IS NULL ORDER BY category, title'
    ),

  add: (link: Partial<QuickLink>): Promise<RunResult> =>
    platform().db.run(
      'INSERT INTO quick_links (title, url, category, uid, updated_at) VALUES (?, ?, ?, ?, ?)',
      [link.title ?? '', link.url ?? '', link.category ?? 'Other', uid(), nowIso()]
    ),

  update: (id: number, link: Partial<QuickLink>): Promise<RunResult> =>
    platform().db.run(
      'UPDATE quick_links SET title = ?, url = ?, category = ?, updated_at = ? WHERE id = ?',
      [link.title ?? '', link.url ?? '', link.category ?? 'Other', nowIso(), id]
    ),

  remove: (id: number): Promise<RunResult> => {
    const at = nowIso();
    return platform().db.run(
      'UPDATE quick_links SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [at, at, id]
    );
  },
};

export const settings = {
  get: async (key: string): Promise<string | null> => {
    const row = await platform().db.get<{ value: string | null }>(
      'SELECT value FROM settings WHERE key = ?',
      [key]
    );
    return row ? row.value : null;
  },

  set: (key: string, value: string): Promise<RunResult> =>
    platform().db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, nowIso()]
    ),
};
