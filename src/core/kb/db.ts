// Knowledge base tables. They live in the main database, so backups and
// snapshots carry them. See docs/knowledge-base-plan.md.

/**
 * Run by initSchema on every launch, so every statement must be repeatable.
 *
 * Deleting a source or topic relies on foreign keys for the cleanup. They are
 * on in the Mac's SQLite and off in the iPad's, which is fine because only the
 * Mac writes to these tables.
 *
 * In kb_search, points use even rowids and topics odd ones. That keeps both in
 * one index and lets the triggers find a row without scanning.
 */
export const KB_SCHEMA = `
  CREATE TABLE IF NOT EXISTS kb_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,              -- 'youtube' or 'article'
    url TEXT NOT NULL UNIQUE,
    youtube_id TEXT UNIQUE,
    title TEXT,
    creator TEXT,
    published_at DATE,
    duration_s INTEGER,
    description TEXT,
    chapters TEXT,                   -- JSON
    tags TEXT,                       -- JSON, the creator's own tags
    content TEXT,                    -- article text, or the video's captions as JSON
    status TEXT NOT NULL DEFAULT 'pending', -- 'fetched', 'extracted' (topics not yet confirmed), 'done'
    error TEXT,
    extraction TEXT,                 -- JSON: the last extraction's suggested topics, tags and name fixes
    usage TEXT,                      -- JSON: the last extraction's model, tokens and cost
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS kb_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER NOT NULL REFERENCES kb_sources(id) ON DELETE CASCADE,
    start_s INTEGER,                 -- null when it isn't from a moment in a video
    type TEXT,
    text TEXT NOT NULL,
    quote TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    unsure TEXT,                     -- what the captions garbled, when nothing settles it
    model TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS kb_points_source ON kb_points(source_id);

  CREATE TABLE IF NOT EXISTS kb_topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    aliases TEXT,                    -- JSON
    article TEXT,
    article_model TEXT,
    article_at DATETIME,
    article_usage TEXT,              -- JSON: model, tokens and cost
    previous_article TEXT,
    previous_article_model TEXT,
    previous_article_at DATETIME,
    previous_article_usage TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- A point added after its topic's article_at is new since the last update.
  CREATE TABLE IF NOT EXISTS kb_topic_points (
    topic_id INTEGER NOT NULL REFERENCES kb_topics(id) ON DELETE CASCADE,
    point_id INTEGER NOT NULL REFERENCES kb_points(id) ON DELETE CASCADE,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (topic_id, point_id)
  );
  CREATE INDEX IF NOT EXISTS kb_topic_points_point ON kb_topic_points(point_id);

  CREATE TABLE IF NOT EXISTS kb_topic_tags (
    topic_id INTEGER NOT NULL REFERENCES kb_topics(id) ON DELETE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (topic_id, tag)
  );

  -- The Mac's background import queue. A finished item is deleted.
  CREATE TABLE IF NOT EXISTS kb_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,              -- 'video' (fetch and read) or 'write' (an article)
    youtube_id TEXT,
    topic_id INTEGER,
    title TEXT,
    state TEXT NOT NULL DEFAULT 'queued', -- 'queued', 'running' or 'failed'
    error TEXT,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- New videos from the watched playlist, waiting to be approved. A video
  -- approved goes to kb_queue and leaves; a dismissed one stays, so the next
  -- check doesn't bring it back.
  CREATE TABLE IF NOT EXISTS kb_inbox (
    youtube_id TEXT PRIMARY KEY,
    title TEXT,
    duration_s INTEGER,
    state TEXT NOT NULL DEFAULT 'new', -- 'new' or 'dismissed'
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS kb_search USING fts5(title, body, tokenize = 'porter unicode61');

  CREATE TRIGGER IF NOT EXISTS kb_points_added AFTER INSERT ON kb_points BEGIN
    INSERT INTO kb_search (rowid, title, body) VALUES (new.id * 2, '', new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS kb_points_changed AFTER UPDATE OF text ON kb_points BEGIN
    UPDATE kb_search SET body = new.text WHERE rowid = new.id * 2;
  END;
  CREATE TRIGGER IF NOT EXISTS kb_points_removed AFTER DELETE ON kb_points BEGIN
    DELETE FROM kb_search WHERE rowid = old.id * 2;
  END;

  CREATE TRIGGER IF NOT EXISTS kb_topics_added AFTER INSERT ON kb_topics BEGIN
    INSERT INTO kb_search (rowid, title, body)
    VALUES (new.id * 2 + 1, new.name || ' ' || coalesce(new.aliases, ''), coalesce(new.article, ''));
  END;
  CREATE TRIGGER IF NOT EXISTS kb_topics_changed AFTER UPDATE OF name, aliases, article ON kb_topics BEGIN
    UPDATE kb_search
    SET title = new.name || ' ' || coalesce(new.aliases, ''), body = coalesce(new.article, '')
    WHERE rowid = new.id * 2 + 1;
  END;
  CREATE TRIGGER IF NOT EXISTS kb_topics_removed AFTER DELETE ON kb_topics BEGIN
    DELETE FROM kb_search WHERE rowid = old.id * 2 + 1;
  END;
`;
