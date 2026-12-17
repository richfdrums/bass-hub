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
  | 'no-captions'
  | 'unavailable'
  | 'exists'
  | 'no-key'
  | 'no-model'
  | 'ytdlp'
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
