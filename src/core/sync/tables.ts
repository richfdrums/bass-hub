// What syncs, in one place: the copy a device writes (copy.ts), the merge of
// someone else's (merge.ts) and the triggers that notice changes (triggers.ts)
// all read these lists. The outgoing copy is built from them, never by deleting
// from a full copy, so nothing that isn't listed can reach iCloud.

import { gearColumns } from '../gearColumns';

/** Bumped with the database's schema version; a copy from a newer one is skipped. */
export const SYNC_SCHEMA_VERSION = 2;

/** Items merged one by one, matched on `uid`, newest `updated_at` winning the whole row. */
export const ITEM_TABLES = {
  gear: {
    // image_path is a file on one device only. It is never sent and never overwritten.
    columns: [...gearColumns.filter((c) => c !== 'image_path'), 'created_at'] as string[],
  },
  trips: {
    columns: ['location', 'lat', 'lng', 'start_date', 'end_date', 'notes', 'total_cost', 'links', 'map_query', 'created_at'],
  },
  quick_links: {
    columns: ['title', 'url', 'category', 'created_at'],
  },
} as const;

export type ItemTable = keyof typeof ITEM_TABLES;
export const ITEM_TABLE_NAMES = Object.keys(ITEM_TABLES) as ItemTable[];

/**
 * The only settings that travel, matched on key. Everything else stays on its
 * device: the Google Maps key, the theme, the import queue and playlist, and
 * the sync switches themselves.
 */
export const SHARED_SETTINGS = ['ai_extract_model', 'ai_write_model', 'ai_ask_model', 'weather_location'] as const;

export const CHAT_COLUMNS = {
  ask_chats: ['id', 'title', 'focus', 'created_at', 'updated_at', 'deleted_at'],
  ask_messages: ['id', 'chat_id', 'role', 'content', 'data', 'created_at'],
} as const;

/**
 * The Knowledge Base. Only the Mac writes it, so it travels Mac to iPad and is
 * replaced as a set, ids included (kb_search is keyed on them). Children first,
 * which is the order to delete in. kb_queue and kb_inbox are the Mac's own.
 */
export const KB_TABLES = ['kb_topic_tags', 'kb_topic_points', 'kb_points', 'kb_topics', 'kb_sources'] as const;

/** Tables whose changes mean "there is something new to publish". */
export const TRACKED_TABLES = [...ITEM_TABLE_NAMES, 'settings', 'ask_chats', 'ask_messages', ...KB_TABLES] as const;

/** Quotes a value as an SQL string literal, for the statements sent as one exec. */
export const sqlString = (value: string): string => `'${value.replace(/'/g, "''")}'`;
