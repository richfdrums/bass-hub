// Reads and writes the knowledge base tables (created in ./db.ts).

import { platform } from '../platform';
import type { KbPoint, KbSource, KbSourceStatus, KbTopic, KbTopicSummary, KbUsage } from '../../shared/kb';
import type { NewArticle } from './article';
import type { CaptionWord } from './captions';

const db = () => platform().db;

/** Parses a JSON column, treating anything unreadable as missing. */
function json<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------- Sources

/** What the Mac fetched for a video, before any AI step. */
export interface NewVideo {
  url: string;
  youtubeId: string;
  title: string;
  creator: string | null;
  publishedAt: string | null;
  durationS: number | null;
  description: string;
  chapters: { start: number; title: string }[];
  tags: string[];
  words: CaptionWord[];
}

/** A source with everything the extract step needs. */
export interface StoredVideo extends NewVideo {
  id: number;
  status: KbSourceStatus;
}

/** A web article with everything the extract step needs. */
export interface StoredArticle {
  id: number;
  status: KbSourceStatus;
  url: string;
  title: string;
  creator: string | null;
  publishedAt: string | null;
  description: string;
  paragraphs: string[];
}

/** The last extraction's suggestions, kept until you confirm the topics. */
export interface SavedExtraction {
  topics: { name: string; aliases: string[] }[];
  tags: string[];
  corrections: { heard: string; meant: string }[];
}

interface SourceRow {
  id: number;
  type: 'youtube' | 'article';
  url: string;
  youtube_id: string | null;
  title: string | null;
  creator: string | null;
  published_at: string | null;
  duration_s: number | null;
  description: string | null;
  chapters: string | null;
  tags: string | null;
  content: string | null;
  status: KbSourceStatus;
  extraction: string | null;
  usage: string | null;
  created_at: string;
  point_count?: number;
}

const toSource = (row: SourceRow): KbSource => ({
  id: row.id,
  type: row.type,
  url: row.url,
  youtubeId: row.youtube_id,
  title: row.title || row.url,
  creator: row.creator,
  publishedAt: row.published_at,
  durationS: row.duration_s,
  description: row.description,
  status: row.status,
  createdAt: row.created_at,
  pointCount: row.point_count ?? 0,
  usage: json<KbUsage | null>(row.usage, null),
});

export const sources = {
  byYoutubeId: (youtubeId: string) =>
    db().get<SourceRow>('SELECT * FROM kb_sources WHERE youtube_id = ?', [youtubeId]).then((r) => r && toSource(r)),

  async addVideo(video: NewVideo): Promise<number> {
    const result = await db().run(
      `INSERT INTO kb_sources (type, url, youtube_id, title, creator, published_at, duration_s,
         description, chapters, tags, content, status)
       VALUES ('youtube', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fetched')`,
      [
        video.url, video.youtubeId, video.title, video.creator, video.publishedAt, video.durationS,
        video.description, JSON.stringify(video.chapters), JSON.stringify(video.tags),
        JSON.stringify({ words: video.words }),
      ]
    );
    return result.lastInsertRowid;
  },

  byUrl: (url: string) =>
    db().get<SourceRow>('SELECT * FROM kb_sources WHERE url = ?', [url]).then((r) => r && toSource(r)),

  async addArticle(article: NewArticle): Promise<number> {
    const result = await db().run(
      `INSERT INTO kb_sources (type, url, title, creator, published_at, description, content, status)
       VALUES ('article', ?, ?, ?, ?, ?, ?, 'fetched')`,
      [
        article.url, article.title, article.creator, article.publishedAt, article.description,
        JSON.stringify({ paragraphs: article.paragraphs, videos: article.videos }),
      ]
    );
    return result.lastInsertRowid;
  },

  async article(id: number): Promise<StoredArticle | null> {
    const row = await db().get<SourceRow>('SELECT * FROM kb_sources WHERE id = ?', [id]);
    if (!row || row.type !== 'article') return null;
    return {
      id: row.id,
      status: row.status,
      url: row.url,
      title: row.title || row.url,
      creator: row.creator,
      publishedAt: row.published_at,
      description: row.description ?? '',
      paragraphs: json<{ paragraphs: string[] }>(row.content, { paragraphs: [] }).paragraphs,
    };
  },

  async video(id: number): Promise<StoredVideo | null> {
    const row = await db().get<SourceRow>('SELECT * FROM kb_sources WHERE id = ?', [id]);
    if (!row || row.type !== 'youtube' || !row.youtube_id) return null;
    return {
      id: row.id,
      status: row.status,
      url: row.url,
      youtubeId: row.youtube_id,
      title: row.title || row.url,
      creator: row.creator,
      publishedAt: row.published_at,
      durationS: row.duration_s,
      description: row.description ?? '',
      chapters: json(row.chapters, []),
      tags: json(row.tags, []),
      words: json<{ words: CaptionWord[] }>(row.content, { words: [] }).words,
    };
  },

  async extraction(id: number): Promise<{ saved: SavedExtraction; usage: KbUsage | null } | null> {
    const row = await db().get<SourceRow>('SELECT extraction, usage FROM kb_sources WHERE id = ?', [id]);
    const saved = json<SavedExtraction | null>(row?.extraction, null);
    return saved && { saved, usage: json<KbUsage | null>(row?.usage, null) };
  },

  /** Topic names this source already feeds. */
  topicNames: (id: number) =>
    db()
      .all<{ name: string }>(
        `SELECT DISTINCT t.name FROM kb_topics t
         JOIN kb_topic_points tp ON tp.topic_id = t.id
         JOIN kb_points p ON p.id = tp.point_id
         WHERE p.source_id = ? ORDER BY t.name`,
        [id]
      )
      .then((rows) => rows.map((r) => r.name)),
};

// ----------------------------------------------------------------- Points

export interface NewPoint {
  startS: number | null;
  type: string;
  text: string;
  quote: string;
  verified: boolean;
  unsure: string | null;
}

interface PointRow {
  id: number;
  source_id: number;
  start_s: number | null;
  type: string | null;
  text: string;
  quote: string | null;
  verified: number;
  unsure: string | null;
}

const toPoint = (row: PointRow): KbPoint => ({
  id: row.id,
  sourceId: row.source_id,
  startS: row.start_s,
  type: row.type ?? 'tip',
  text: row.text,
  quote: row.quote,
  verified: row.verified === 1,
  unsure: row.unsure,
});

/**
 * Replaces a source's points with a new extraction, all at once. The old
 * points' topic links go with them, so the topics show the source as new.
 */
export async function saveExtraction(
  sourceId: number,
  points: NewPoint[],
  extraction: SavedExtraction,
  usage: KbUsage,
  model: string
): Promise<void> {
  await db().transaction(async () => {
    await db().run('DELETE FROM kb_topic_points WHERE point_id IN (SELECT id FROM kb_points WHERE source_id = ?)', [sourceId]);
    await db().run('DELETE FROM kb_points WHERE source_id = ?', [sourceId]);
    for (const p of points) {
      await db().run(
        `INSERT INTO kb_points (source_id, start_s, type, text, quote, verified, unsure, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [sourceId, p.startS, p.type, p.text, p.quote, p.verified ? 1 : 0, p.unsure, model]
      );
    }
    await db().run(
      `UPDATE kb_sources SET status = 'extracted', extraction = ?, usage = ?, error = NULL WHERE id = ?`,
      [JSON.stringify(extraction), JSON.stringify(usage), sourceId]
    );
  });
}

export const pointCounts = (sourceId: number) =>
  db().get<{ total: number; verified: number }>(
    'SELECT COUNT(*) AS total, COALESCE(SUM(verified), 0) AS verified FROM kb_points WHERE source_id = ?',
    [sourceId]
  ).then((r) => r ?? { total: 0, verified: 0 });

// ----------------------------------------------------------------- Topics

interface TopicRow {
  id: number;
  name: string;
  aliases: string | null;
  article: string | null;
  article_model: string | null;
  article_at: string | null;
  article_usage: string | null;
  previous_article: string | null;
  previous_article_model: string | null;
  previous_article_at: string | null;
  source_count: number;
  new_source_count: number;
}

/** Distinct sources per topic, and those added since the article was written. */
const TOPIC_COUNTS = `
  (SELECT COUNT(DISTINCT p.source_id) FROM kb_topic_points tp JOIN kb_points p ON p.id = tp.point_id
   WHERE tp.topic_id = t.id) AS source_count,
  (SELECT COUNT(DISTINCT p.source_id) FROM kb_topic_points tp JOIN kb_points p ON p.id = tp.point_id
   WHERE tp.topic_id = t.id AND (t.article_at IS NULL OR tp.added_at > t.article_at)) AS new_source_count`;

async function tagsByTopic(): Promise<Map<number, string[]>> {
  const rows = await db().all<{ topic_id: number; tag: string }>('SELECT topic_id, tag FROM kb_topic_tags ORDER BY tag');
  const map = new Map<number, string[]>();
  for (const { topic_id, tag } of rows) map.set(topic_id, [...(map.get(topic_id) ?? []), tag]);
  return map;
}

const toSummary = (row: TopicRow, tags: string[]): KbTopicSummary => ({
  id: row.id,
  name: row.name,
  aliases: json(row.aliases, []),
  tags,
  sourceCount: row.source_count,
  newSourceCount: row.article ? row.new_source_count : 0,
  hasArticle: Boolean(row.article),
  articleAt: row.article_at,
});

export const topics = {
  async list(): Promise<KbTopicSummary[]> {
    const rows = await db().all<TopicRow>(`SELECT t.*, ${TOPIC_COUNTS} FROM kb_topics t ORDER BY t.name`);
    const tags = await tagsByTopic();
    return rows.map((r) => toSummary(r, tags.get(r.id) ?? []));
  },

  /** Names and other names, to steer suggestions toward existing topics. */
  names: () =>
    db()
      .all<{ id: number; name: string; aliases: string | null }>('SELECT id, name, aliases FROM kb_topics ORDER BY name')
      .then((rows) => rows.map((r) => ({ id: r.id, name: r.name, aliases: json<string[]>(r.aliases, []) }))),

  async get(id: number): Promise<KbTopic | null> {
    const row = await db().get<TopicRow>(`SELECT t.*, ${TOPIC_COUNTS} FROM kb_topics t WHERE t.id = ?`, [id]);
    if (!row) return null;
    const tags = (await tagsByTopic()).get(id) ?? [];
    const points = await db().all<PointRow>(
      `SELECT p.* FROM kb_points p JOIN kb_topic_points tp ON tp.point_id = p.id
       WHERE tp.topic_id = ? ORDER BY p.source_id, p.id`,
      [id]
    );
    const sourceRows = await db().all<SourceRow>(
      `SELECT s.*, (SELECT COUNT(*) FROM kb_points WHERE source_id = s.id) AS point_count
       FROM kb_sources s WHERE s.id IN (
         SELECT p.source_id FROM kb_points p JOIN kb_topic_points tp ON tp.point_id = p.id WHERE tp.topic_id = ?)
       ORDER BY s.published_at, s.id`,
      [id]
    );
    return {
      ...toSummary(row, tags),
      article: row.article,
      articleModel: row.article_model,
      articleUsage: json<KbUsage | null>(row.article_usage, null),
      hasPrevious: Boolean(row.previous_article),
      previousArticleAt: row.previous_article_at,
      previousArticleModel: row.previous_article_model,
      sources: sourceRows.map(toSource),
      points: points.map(toPoint),
    };
  },

  /**
   * Adds all of a source's points to a topic, creating it if needed, and
   * merges in other names and tags. Returns the topic's ID.
   */
  async addSource(sourceId: number, name: string, aliases: string[], tags: string[]): Promise<number> {
    const existing = await db().get<{ id: number; name: string; aliases: string | null }>(
      'SELECT id, name, aliases FROM kb_topics WHERE name = ?',
      [name]
    );
    let id: number;
    if (existing) {
      id = existing.id;
      const merged = mergeNames(json<string[]>(existing.aliases, []), aliases, existing.name);
      await db().run('UPDATE kb_topics SET aliases = ? WHERE id = ?', [JSON.stringify(merged), id]);
    } else {
      const result = await db().run('INSERT INTO kb_topics (name, aliases) VALUES (?, ?)', [
        name,
        JSON.stringify(mergeNames([], aliases, name)),
      ]);
      id = result.lastInsertRowid;
    }
    await db().run(
      'INSERT OR IGNORE INTO kb_topic_points (topic_id, point_id) SELECT ?, id FROM kb_points WHERE source_id = ?',
      [id, sourceId]
    );
    for (const tag of new Set(tags.map(tagForm).filter(Boolean))) {
      await db().run('INSERT OR IGNORE INTO kb_topic_tags (topic_id, tag) VALUES (?, ?)', [id, tag]);
    }
    return id;
  },

  markSourceDone: (sourceId: number) => db().run("UPDATE kb_sources SET status = 'done' WHERE id = ?", [sourceId]),

  /** Saves a new article and keeps the one it replaces. */
  saveArticle: (id: number, article: string, usage: KbUsage) =>
    db().run(
      `UPDATE kb_topics SET
         previous_article = article, previous_article_model = article_model,
         previous_article_at = article_at, previous_article_usage = article_usage,
         article = ?, article_model = ?, article_at = CURRENT_TIMESTAMP, article_usage = ?
       WHERE id = ?`,
      [article, usage.model, JSON.stringify(usage), id]
    ),

  /** Swaps the article with the previous one, so a restore can be undone the same way. */
  restorePrevious: (id: number) =>
    db().run(
      `UPDATE kb_topics SET
         article = previous_article, article_model = previous_article_model,
         article_at = previous_article_at, article_usage = previous_article_usage,
         previous_article = article, previous_article_model = article_model,
         previous_article_at = article_at, previous_article_usage = article_usage
       WHERE id = ? AND previous_article IS NOT NULL`,
      [id]
    ),
};

/** Adds new names to a list, skipping repeats and the topic's own name, ignoring case. */
/** One spelling per tag: "Damiki-Rig" and "damiki rig" are the same tag. */
export const tagForm = (tag: string): string => tag.toLowerCase().replace(/[-_\s]+/g, ' ').trim();

export function mergeNames(current: string[], added: string[], own: string): string[] {
  const seen = new Set([own.trim().toLowerCase()]);
  const out: string[] = [];
  for (const name of [...current, ...added]) {
    const clean = name.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

// ------------------------------------------------------------------ Queue

export interface QueueRow {
  id: number;
  kind: 'video' | 'write';
  youtube_id: string | null;
  topic_id: number | null;
  title: string | null;
  state: 'queued' | 'running' | 'failed';
  error: string | null;
}

export const queue = {
  list: () => db().all<QueueRow>('SELECT * FROM kb_queue ORDER BY id'),

  /** The next item to run. Videos go first, so articles are written from everything read. */
  next: () =>
    db().get<QueueRow>(
      "SELECT * FROM kb_queue WHERE state = 'queued' ORDER BY kind = 'write', id LIMIT 1"
    ),

  /** Adds videos that aren't in the library or the queue yet. Returns how many were added. */
  async addVideos(videos: { youtubeId: string; title: string }[]): Promise<number> {
    let added = 0;
    await db().transaction(async () => {
      for (const v of videos) {
        const known = await db().get<{ n: number }>(
          `SELECT (SELECT COUNT(*) FROM kb_sources WHERE youtube_id = ? AND status <> 'fetched')
                + (SELECT COUNT(*) FROM kb_queue WHERE youtube_id = ?) AS n`,
          [v.youtubeId, v.youtubeId]
        );
        if (known?.n) continue;
        await db().run("INSERT INTO kb_queue (kind, youtube_id, title) VALUES ('video', ?, ?)", [v.youtubeId, v.title]);
        added += 1;
      }
    });
    return added;
  },

  /** Adds articles to write, skipping topics already waiting. */
  async addWrites(topicList: { id: number; name: string }[]): Promise<void> {
    await db().transaction(async () => {
      for (const t of topicList) {
        const waiting = await db().get<{ id: number }>(
          "SELECT id FROM kb_queue WHERE kind = 'write' AND topic_id = ? AND state = 'queued'",
          [t.id]
        );
        if (!waiting) await db().run("INSERT INTO kb_queue (kind, topic_id, title) VALUES ('write', ?, ?)", [t.id, t.name]);
      }
    });
  },

  setState: (id: number, state: QueueRow['state'], error: string | null = null) =>
    db().run('UPDATE kb_queue SET state = ?, error = ? WHERE id = ?', [state, error, id]),

  remove: (id: number) => db().run('DELETE FROM kb_queue WHERE id = ?', [id]),

  clearWaiting: () => db().run("DELETE FROM kb_queue WHERE state <> 'running'"),

  /** After a restart nothing is running, so whatever was is queued again. */
  requeueRunning: () => db().run("UPDATE kb_queue SET state = 'queued' WHERE state = 'running'"),
};

/** Where each of these videos already is: imported, waiting for review, or queued. */
export async function videoStates(youtubeIds: string[]): Promise<Map<string, 'imported' | 'review' | 'queued'>> {
  const states = new Map<string, 'imported' | 'review' | 'queued'>();
  if (!youtubeIds.length) return states;
  const marks = youtubeIds.map(() => '?').join(',');
  const queued = await db().all<{ youtube_id: string }>(`SELECT youtube_id FROM kb_queue WHERE youtube_id IN (${marks})`, youtubeIds);
  for (const r of queued) states.set(r.youtube_id, 'queued');
  const known = await db().all<{ youtube_id: string; status: KbSourceStatus }>(
    `SELECT youtube_id, status FROM kb_sources WHERE youtube_id IN (${marks})`,
    youtubeIds
  );
  for (const r of known) {
    if (r.status === 'done') states.set(r.youtube_id, 'imported');
    else if (r.status === 'extracted') states.set(r.youtube_id, 'review');
  }
  return states;
}

/** Sources read and waiting for their topics, oldest first. */
export const awaitingReview = () =>
  db()
    .all<{ id: number }>("SELECT id FROM kb_sources WHERE status = 'extracted' ORDER BY created_at, id")
    .then((rows) => rows.map((r) => r.id));

/**
 * Deletes a source that isn't filed under a topic. Its points and their
 * search entries go with it.
 */
export async function discardSource(id: number): Promise<boolean> {
  const filed = await db().get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM kb_topic_points tp JOIN kb_points p ON p.id = tp.point_id WHERE p.source_id = ?',
    [id]
  );
  if (filed?.n) return false;
  await db().transaction(async () => {
    await db().run('DELETE FROM kb_points WHERE source_id = ?', [id]);
    await db().run('DELETE FROM kb_sources WHERE id = ?', [id]);
  });
  return true;
}

// ----------------------------------------------------------------- Search

/**
 * Topic IDs whose name, other names, article or points match every word,
 * best match first. Words match as prefixes, so "strol" finds Strolling.
 */
export async function search(query: string): Promise<number[]> {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return [];
  const match = words.map((w) => `"${w}"*`).join(' ');
  const rows = await db().all<{ rowid: number }>(
    'SELECT rowid FROM kb_search WHERE kb_search MATCH ? ORDER BY rank LIMIT 500',
    [match]
  );
  const pointIds = rows.filter((r) => r.rowid % 2 === 0).map((r) => r.rowid / 2);
  const topicOf = new Map<number, number[]>();
  if (pointIds.length) {
    const links = await db().all<{ point_id: number; topic_id: number }>(
      `SELECT point_id, topic_id FROM kb_topic_points WHERE point_id IN (${pointIds.map(() => '?').join(',')})`,
      pointIds
    );
    for (const { point_id, topic_id } of links) topicOf.set(point_id, [...(topicOf.get(point_id) ?? []), topic_id]);
  }
  const ordered = new Set<number>();
  for (const { rowid } of rows) {
    if (rowid % 2 === 1) ordered.add((rowid - 1) / 2);
    else for (const id of topicOf.get(rowid / 2) ?? []) ordered.add(id);
  }
  return [...ordered];
}

/** Words a question is made of that say nothing about what it's after. */
const QUESTION_WORDS = new Set(
  ('a an and any are as at be best better but by can could do does did for from get got have how i if in into is it ' +
   'its me my of on or should so than that the them then there these they this to use using was what when where which ' +
   'who why will with would you your about some own').split(' ')
);

export interface AskMatches {
  /** Matching points, best first. */
  pointIds: number[];
  /** Topics with an article, most matches first. */
  topicIds: number[];
}

/**
 * What the library holds on a question. Unlike `search`, any word may match,
 * because a question is a sentence, not a filter.
 */
export async function searchForAsk(text: string, pointLimit: number, topicLimit: number): Promise<AskMatches> {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter(
    (w) => w.length > 1 && !QUESTION_WORDS.has(w)
  );
  if (!words.length) return { pointIds: [], topicIds: [] };
  const rows = await db().all<{ rowid: number }>(
    'SELECT rowid FROM kb_search WHERE kb_search MATCH ? ORDER BY rank LIMIT 400',
    [words.map((w) => `"${w}"*`).join(' OR ')]
  );
  const pointIds = rows.filter((r) => r.rowid % 2 === 0).map((r) => r.rowid / 2);

  // A topic scores for its own name and article, and for each matching point it holds.
  const score = new Map<number, number>();
  for (const r of rows) if (r.rowid % 2 === 1) score.set((r.rowid - 1) / 2, 10);
  if (pointIds.length) {
    const links = await db().all<{ topic_id: number; n: number }>(
      `SELECT topic_id, COUNT(*) AS n FROM kb_topic_points WHERE point_id IN (${pointIds.map(() => '?').join(',')})
       GROUP BY topic_id`,
      pointIds
    );
    for (const { topic_id, n } of links) score.set(topic_id, (score.get(topic_id) ?? 0) + n);
  }
  const withArticle = new Set(
    (await db().all<{ id: number }>('SELECT id FROM kb_topics WHERE article IS NOT NULL')).map((r) => r.id)
  );
  const topicIds = [...score.entries()]
    .filter(([id]) => withArticle.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, topicLimit)
    .map(([id]) => id);
  return { pointIds: pointIds.slice(0, pointLimit), topicIds };
}

/** Points by ID, with the first topic each is filed under. */
export async function pointsById(ids: number[]): Promise<(KbPoint & { topic: string | null })[]> {
  if (!ids.length) return [];
  const rows = await db().all<PointRow & { topic: string | null }>(
    `SELECT p.*, (SELECT t.name FROM kb_topic_points tp JOIN kb_topics t ON t.id = tp.topic_id
                  WHERE tp.point_id = p.id ORDER BY t.id LIMIT 1) AS topic
     FROM kb_points p WHERE p.id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  const byId = new Map(rows.map((r) => [r.id, { ...toPoint(r), topic: r.topic }]));
  return ids.map((id) => byId.get(id)).filter((p): p is KbPoint & { topic: string | null } => Boolean(p));
}

export async function sourcesById(ids: number[]): Promise<KbSource[]> {
  if (!ids.length) return [];
  const rows = await db().all<SourceRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM kb_points WHERE source_id = s.id) AS point_count
     FROM kb_sources s WHERE s.id IN (${ids.map(() => '?').join(',')}) ORDER BY s.published_at, s.id`,
    ids
  );
  return rows.map(toSource);
}

/** Brands in the gear catalog, to help fix names the captions garble. */
export const gearBrands = () =>
  db()
    .all<{ brand: string }>("SELECT DISTINCT brand FROM gear WHERE deleted_at IS NULL AND brand IS NOT NULL AND TRIM(brand) <> '' ORDER BY brand")
    .then((rows) => rows.map((r) => r.brand.trim()));

// ------------------------------------------------------------------ Inbox

interface InboxRow {
  youtube_id: string;
  title: string | null;
  duration_s: number | null;
  added_at: string;
}

/** New videos from the watched playlist. See kb_inbox. */
export const inbox = {
  list: () =>
    db()
      .all<InboxRow>("SELECT youtube_id, title, duration_s, added_at FROM kb_inbox WHERE state = 'new' ORDER BY added_at, rowid")
      .then((rows) =>
        rows.map((r) => ({ youtubeId: r.youtube_id, title: r.title || r.youtube_id, durationS: r.duration_s, addedAt: r.added_at }))
      ),

  count: () =>
    db()
      .get<{ n: number }>("SELECT COUNT(*) AS n FROM kb_inbox WHERE state = 'new'")
      .then((r) => r?.n ?? 0),

  /** Adds videos not seen before; returns how many were added. */
  async add(videos: { youtubeId: string; title: string; durationS: number | null }[]): Promise<number> {
    let added = 0;
    await db().transaction(async () => {
      for (const v of videos) {
        const result = await db().run('INSERT OR IGNORE INTO kb_inbox (youtube_id, title, duration_s) VALUES (?, ?, ?)', [
          v.youtubeId,
          v.title,
          v.durationS,
        ]);
        added += result.changes;
      }
    });
    return added;
  },

  /** Takes approved videos out; the caller queues them. */
  async remove(youtubeIds: string[]): Promise<void> {
    if (!youtubeIds.length) return;
    await db().run(`DELETE FROM kb_inbox WHERE youtube_id IN (${youtubeIds.map(() => '?').join(',')})`, youtubeIds);
  },

  async dismiss(youtubeIds: string[]): Promise<void> {
    if (!youtubeIds.length) return;
    await db().run(
      `UPDATE kb_inbox SET state = 'dismissed' WHERE youtube_id IN (${youtubeIds.map(() => '?').join(',')})`,
      youtubeIds
    );
  },

  /** Forgets everything, for when the playlist is removed or replaced. */
  clear: () => db().run('DELETE FROM kb_inbox'),
};
