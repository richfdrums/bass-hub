// Knowledge Base types and the API both shells offer. Reading is shared;
// importing runs on the Mac only (see docs/knowledge-base-plan.md).

/** Tokens and cost of one AI call. Cost is null when it isn't known. */
export interface KbUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
}

export type KbSourceStatus = 'fetched' | 'extracted' | 'done';

export interface KbSource {
  id: number;
  type: 'youtube' | 'article';
  url: string;
  youtubeId: string | null;
  title: string;
  creator: string | null;
  publishedAt: string | null;
  durationS: number | null;
  description: string | null;
  status: KbSourceStatus;
  createdAt: string;
  pointCount: number;
  /** The last extraction's call. */
  usage: KbUsage | null;
}

export interface KbPoint {
  id: number;
  sourceId: number;
  /** Null when the point comes from the description, not a moment in the video. */
  startS: number | null;
  type: string;
  text: string;
  quote: string | null;
  /** The quote was found in the captions or the description. */
  verified: boolean;
  unsure: string | null;
}

export interface KbTopicSummary {
  id: number;
  name: string;
  aliases: string[];
  tags: string[];
  sourceCount: number;
  /** Sources with points added since the article was written. */
  newSourceCount: number;
  hasArticle: boolean;
  articleAt: string | null;
}

export interface KbTopic extends KbTopicSummary {
  /** Markdown with citations as [p12] or [p12, p14], where 12 is a point ID. */
  article: string | null;
  articleModel: string | null;
  articleUsage: KbUsage | null;
  hasPrevious: boolean;
  previousArticleAt: string | null;
  previousArticleModel: string | null;
  sources: KbSource[];
  points: KbPoint[];
}

export interface KbSuggestion {
  name: string;
  aliases: string[];
  /** Set when the suggestion matches a topic you already have. */
  existingTopicId: number | null;
  existingName: string | null;
}

export interface KbExtraction {
  sourceId: number;
  title: string;
  youtubeId: string | null;
  durationS: number | null;
  pointCount: number;
  verifiedCount: number;
  usage: KbUsage | null;
  suggestions: KbSuggestion[];
  tags: string[];
}

export interface KbWriteResult {
  usage: KbUsage;
  /** Citations to points that don't exist, removed from the article. */
  droppedCitations: number;
}

/** Why an import step failed, so the page can offer the right next step. */
export type KbErrorCode =
  | 'not-youtube'
  | 'not-article'
  | 'no-captions'
  | 'unavailable'
  | 'exists'
  | 'no-key'
  | 'no-model'
  | 'ytdlp'
  /** YouTube answered 429 Too Many Requests: wait, then try again. */
  | 'rate-limited'
  | 'cancelled'
  | 'failed';

export type KbResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: KbErrorCode; message: string; sourceId?: number };

export interface KbFetched {
  sourceId: number;
  title: string;
  status: KbSourceStatus;
}

export interface KbYtdlpStatus {
  installed: boolean;
  version: string | null;
}

/** Where a listed video already is in the library. */
export type KbVideoState = 'imported' | 'review' | 'queued' | null;

export interface KbListedVideo {
  youtubeId: string;
  title: string;
  durationS: number | null;
  views: number | null;
  state: KbVideoState;
}

/** The videos of a channel or playlist, newest first as YouTube lists them. */
export interface KbVideoList {
  title: string;
  videos: KbListedVideo[];
  /** The list was cut at the most Bass Hub fetches. */
  capped: boolean;
}

export interface KbQueueItem {
  id: number;
  /** A video to fetch and read, or a topic whose article to write. */
  kind: 'video' | 'write';
  title: string;
  youtubeId: string | null;
  topicId: number | null;
  state: 'queued' | 'running' | 'failed';
  /** What the running item is doing now. */
  step: string | null;
  /** When the running item started, in ms since the epoch. */
  startedAt: number | null;
  error: string | null;
}

export interface KbQueueState {
  items: KbQueueItem[];
  /** Why the queue is stopped, or null while it runs. */
  paused: string | null;
  /** When YouTube limits requests, the queue waits until then (ms since the epoch). */
  waitingUntil: number | null;
  /** Videos read and waiting for you to confirm their topics. */
  reviewCount: number;
  /** New videos from the watched playlist, waiting to be approved. */
  inboxCount: number;
}

/** The unlisted YouTube playlist Bass Hub watches for new videos. */
export interface KbPlaylist {
  /** The playlist's address, as Bass Hub lists it. */
  url: string;
  title: string;
  videoCount: number;
  /** When it was last checked, ISO. */
  checkedAt: string | null;
  /** Why the last check failed, or null. */
  error: string | null;
}

/** A video in the inbox. */
export interface KbInboxVideo {
  youtubeId: string;
  title: string;
  durationS: number | null;
  addedAt: string;
}

/** Reading the library. Shared by both shells. */
export interface KnowledgeApi {
  kbListTopics(): Promise<KbTopicSummary[]>;
  kbGetTopic(id: number): Promise<KbTopic | null>;
  /** Topic IDs that match, best first. */
  kbSearch(query: string): Promise<number[]>;
}

/** Importing and writing. Mac only. */
export interface KnowledgeImportApi {
  kbYtdlpStatus(): Promise<KbYtdlpStatus>;
  /** Installs yt-dlp, or replaces it with the latest release. */
  kbYtdlpInstall(): Promise<KbResult<KbYtdlpStatus>>;
  /**
   * Saves a video's details and captions. A video that is already in the
   * library returns code 'exists' with its sourceId, unless it was left
   * unfinished, in which case it is returned to carry on from.
   */
  kbFetchVideo(url: string): Promise<KbResult<KbFetched>>;
  /**
   * Saves a web article's text. Like kbFetchVideo, an imported page returns
   * 'exists'. `videos` lists the YouTube videos the page embeds or links to,
   * which may be better imported instead.
   */
  kbFetchArticle(url: string): Promise<KbResult<KbFetched & { videos: string[] }>>;
  /** Extracts points from the saved captions, replacing any earlier ones. */
  kbExtract(sourceId: number): Promise<KbResult<KbExtraction>>;
  /** The saved result of the last extraction, to carry on an unfinished import. */
  kbGetExtraction(sourceId: number): Promise<KbResult<KbExtraction>>;
  /** Adds the source's points to these topics, creating the ones that don't exist. */
  kbAddToTopics(sourceId: number, topics: { name: string; aliases: string[] }[]): Promise<KbResult<number[]>>;
  kbWriteTopic(topicId: number): Promise<KbResult<KbWriteResult>>;
  /** Swaps the article with the one it replaced. */
  kbRestorePrevious(topicId: number): Promise<KbResult<null>>;
  /** Stops the extraction or writing that is running. */
  kbCancel(): Promise<void>;

  /** The videos of a channel or playlist link. */
  kbListVideos(url: string): Promise<KbResult<KbVideoList>>;
  /**
   * The background queue. It runs one item at a time, is kept in the
   * database so it carries on after a restart, and sends 'kb-queue-changed'
   * whenever it moves.
   */
  kbQueue(): Promise<KbQueueState>;
  /** Adds videos to read. Ones already imported, waiting or queued are skipped. */
  kbQueueVideos(videos: { youtubeId: string; title: string }[]): Promise<KbQueueState & { added: number }>;
  /** Adds articles to write. A topic already waiting to be written is skipped. */
  kbQueueWrites(topics: { id: number; name: string }[]): Promise<KbQueueState>;
  /** Removes an item, stopping it if it is running. */
  kbQueueRemove(id: number): Promise<KbQueueState>;
  /** Removes every item that hasn't started. */
  kbQueueClear(): Promise<KbQueueState>;
  /** Puts a failed item back in the queue. */
  kbQueueRetry(id: number): Promise<KbQueueState>;
  /** Stops after putting the running item back, or starts again. */
  kbQueuePause(paused: boolean): Promise<KbQueueState>;
  /** Calls back whenever the queue changes. Returns a function that stops it. */
  kbOnQueueChange(callback: () => void): () => void;
  /** Videos read and waiting for their topics, oldest first. */
  kbPendingReview(): Promise<KbExtraction[]>;

  /** The watched playlist, or null when none is set. */
  kbPlaylist(): Promise<KbPlaylist | null>;
  /**
   * Watches this playlist from now on, replacing any other. It is read at
   * once, so a link that can't be read is refused, and its videos that aren't
   * in the library or the queue go to the inbox.
   */
  kbSetPlaylist(url: string): Promise<KbResult<KbPlaylist>>;
  /** Stops watching the playlist and empties the inbox. */
  kbRemovePlaylist(): Promise<void>;
  /** Checks the playlist now. Checks also run at launch and every hour. */
  kbCheckPlaylist(): Promise<KbResult<KbPlaylist>>;
  kbInbox(): Promise<KbInboxVideo[]>;
  /** Moves videos from the inbox to the import queue. */
  kbInboxApprove(youtubeIds: string[]): Promise<KbQueueState & { added: number }>;
  /** Takes videos out of the inbox for good, even while they stay in the playlist. */
  kbInboxDismiss(youtubeIds: string[]): Promise<KbQueueState>;
  /** Deletes a source that hasn't been filed under any topic yet. */
  kbDiscardSource(sourceId: number): Promise<KbResult<null>>;
}

/** Where the iPad's native player goes: the video area, in the page's CSS pixels. */
export interface KbPlayerFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Hidden while something, such as the expanded sidebar, covers its place. */
  hidden?: boolean;
}

/**
 * The iPad plays YouTube in a native view laid over the page, because YouTube
 * refuses embeds from the app's capacitor:// page (see YouTubePlayerPlugin.swift).
 * The Mac embeds an iframe instead, so it has none of this.
 */
export interface KbNativePlayerApi {
  /** Plays from `start` seconds: the same video seeks, another one loads. */
  kbPlayerPlay(options: { videoId: string; start: number } & KbPlayerFrame): Promise<void>;
  kbPlayerPlace(frame: KbPlayerFrame): Promise<void>;
  kbPlayerClose(): Promise<void>;
}
