// The database schema as it was at version 1 (before sync), copied from src/core/db.ts
// at commit 694cff8. Tests build old databases from it to check the migration.
export const V1_SCHEMA = `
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
