import type { GearItem } from '../shared/api';

/**
 * Whitelist for gear inserts/updates. A new gear column must be added here
 * *and* to the schema in db.ts, or it is silently dropped. It must also be
 * synced (src/core/sync/tables.ts reads this list), unless it is local to one
 * device like `image_path`.
 */
export const gearColumns = [
  'category', 'brand', 'model', 'description', 'image_path', 'image_url', 'color',
  'is_wishlist', 'count', 'url',
  'length', 'power', 'action', 'type', 'size',
  'gear_ratio', 'lure_type', 'weight', 'line_type',
  'test', 'spool_size', 'terminal_type', 'sub_type',
  'terminal_size', 'terminal_weight',
] as const satisfies readonly (keyof GearItem)[];
