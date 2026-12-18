// The AI steps of an import: extract points from a source, file them under
// topics, and write a topic's article. Fetching runs in the Mac's main
// process (src/main/kb/); everything here is platform-neutral.

import { AI_TASKS } from '../../shared/ai';
import type { KbExtraction, KbSuggestion, KbUsage, KbWriteResult } from '../../shared/kb';
import { AiError, type AiReply, type AiRequest } from '../ai/client';
import type { Ai } from '../ai';
import { inDescription, locateQuote, normalize, transcriptLines } from './captions';
import {
  ARTICLE_EXTRACT_SCHEMA, ARTICLE_EXTRACT_SYSTEM, EXTRACT_SCHEMA, EXTRACT_SYSTEM, WRITE_SYSTEM,
  articleExtractUser, extractUser, writeUser,
} from './prompts';
import { gearBrands, pointCounts, saveExtraction, sources, topics, type NewPoint, type SavedExtraction } from './store';

/** Replies need room: an extraction once took more than 24,000 tokens. */
const MAX_TOKENS = 64_000;

/**
 * Reading is careful copying more than thinking. Left to itself, DeepSeek V4.1
 * Flash on some OpenRouter hosts reasoned for over 40,000 tokens on a
 * 20-minute video (4x the cost) and on the next one ran out of room.
 */
const EXTRACT_REASONING = 'low';

interface RawPoint {
  type: string;
  text: string;
  from: 'transcript' | 'description';
  quote: string;
  start_s: number;
  unsure: string;
}

interface RawExtraction extends SavedExtraction {
  points: RawPoint[];
}

const usageOf = (reply: AiReply): KbUsage => ({
  model: reply.model,
  inputTokens: reply.inputTokens,
  outputTokens: reply.outputTokens,
  cost: reply.cost,
});

/**
 * Runs one AI job, trying once more when the connection drops partway, which
 * happened in about one in three long replies while testing.
 */
async function runWithRetry(ai: Ai, task: 'extract' | 'write', request: AiRequest): Promise<AiReply> {
  try {
    return await ai.run(task, request);
  } catch (err) {
    if (!(err instanceof AiError) || !err.retryable || request.signal?.aborted) throw err;
    console.warn(`${AI_TASKS[task].label} failed, trying again:`, err.message);
    return ai.run(task, request);
  }
}

/** Matches suggestions to topics you already have, by name or other name. */
async function matchSuggestions(suggested: SavedExtraction['topics']): Promise<KbSuggestion[]> {
  const existing = await topics.names();
  const index = new Map<string, { id: number; name: string }>();
  for (const t of existing) for (const n of [t.name, ...t.aliases]) index.set(normalize(n), t);
  const seen = new Set<number>();
  const out: KbSuggestion[] = [];
  for (const s of suggested) {
    const hit = [s.name, ...s.aliases].map((n) => index.get(normalize(n))).find(Boolean) ?? null;
    if (hit && seen.has(hit.id)) continue;
    if (hit) seen.add(hit.id);
    out.push({ name: hit?.name ?? s.name, aliases: s.aliases, existingTopicId: hit?.id ?? null, existingName: hit?.name ?? null });
  }
  return out;
}

async function describe(
  source: { id: number; title: string; youtubeId: string | null; durationS: number | null },
  saved: SavedExtraction,
  usage: KbUsage | null
): Promise<KbExtraction> {
  const sourceId = source.id;
  const counts = await pointCounts(sourceId);
  return {
    sourceId,
    title: source.title,
    youtubeId: source.youtubeId,
    durationS: source.durationS,
    pointCount: counts.total,
    verifiedCount: counts.verified,
    usage,
    suggestions: await matchSuggestions(saved.topics),
    tags: saved.tags,
  };
}

/** Extracts points from a source's saved text, replacing earlier ones. */
export async function extractSource(ai: Ai, sourceId: number, signal?: AbortSignal): Promise<KbExtraction> {
  const video = await sources.video(sourceId);
  if (!video) return extractArticle(ai, sourceId, signal);
  const context = {
    topics: (await topics.names()).map(({ name, aliases }) => ({ name, aliases })),
    brands: await gearBrands(),
  };
  const reply = await runWithRetry(ai, 'extract', {
    system: EXTRACT_SYSTEM,
    messages: [{
      role: 'user',
      content: extractUser(
        { ...video, creator: video.creator ?? 'unknown', published: video.publishedAt ?? 'unknown' },
        transcriptLines(video.words),
        context
      ),
    }],
    maxTokens: MAX_TOKENS,
    schema: EXTRACT_SCHEMA,
    reasoning: EXTRACT_REASONING,
    signal,
  });

  let raw: RawExtraction;
  try {
    raw = JSON.parse(reply.text);
  } catch {
    throw new AiError('The extraction model sent a reply that isn’t valid data. Try again, or choose another model.');
  }

  const points: NewPoint[] = raw.points.map((p) => {
    const fromDescription = p.from === 'description';
    const found = fromDescription ? null : locateQuote(p.quote, video.words, p.start_s);
    return {
      startS: fromDescription ? null : (found ?? Math.max(0, Math.floor(p.start_s))),
      type: p.type,
      text: p.text,
      quote: p.quote,
      verified: fromDescription ? inDescription(p.quote, video.description) : found !== null,
      unsure: p.unsure?.trim() || null,
    };
  });
  const saved: SavedExtraction = { topics: raw.topics, tags: raw.tags, corrections: raw.corrections };
  const usage = usageOf(reply);
  await saveExtraction(sourceId, points, saved, usage, reply.model);
  return describe(video, saved, usage);
}

interface RawArticlePoint {
  type: string;
  text: string;
  quote: string;
  paragraph: number;
  unsure: string;
}

/** Extracts points from a web article's saved text. Its points have no time. */
async function extractArticle(ai: Ai, sourceId: number, signal?: AbortSignal): Promise<KbExtraction> {
  const article = await sources.article(sourceId);
  if (!article) throw new AiError('That source is no longer in the library.');
  const reply = await runWithRetry(ai, 'extract', {
    system: ARTICLE_EXTRACT_SYSTEM,
    messages: [{
      role: 'user',
      content: articleExtractUser(
        { ...article, creator: article.creator ?? 'unknown', published: article.publishedAt ?? 'unknown' },
        { topics: (await topics.names()).map(({ name, aliases }) => ({ name, aliases })) }
      ),
    }],
    maxTokens: MAX_TOKENS,
    schema: ARTICLE_EXTRACT_SCHEMA,
    reasoning: EXTRACT_REASONING,
    signal,
  });

  let raw: SavedExtraction & { points: RawArticlePoint[] };
  try {
    raw = JSON.parse(reply.text);
  } catch {
    throw new AiError('The extraction model sent a reply that isn’t valid data. Try again, or choose another model.');
  }

  const text = normalize(article.paragraphs.join(' '));
  const points: NewPoint[] = raw.points.map((p) => {
    const needle = normalize(p.quote);
    return {
      startS: null,
      type: p.type,
      text: p.text,
      quote: p.quote,
      verified: needle.length >= 12 && text.includes(needle),
      unsure: p.unsure?.trim() || null,
    };
  });
  const saved: SavedExtraction = { topics: raw.topics, tags: raw.tags, corrections: [] };
  const usage = usageOf(reply);
  await saveExtraction(sourceId, points, saved, usage, reply.model);
  return describe({ id: article.id, title: article.title, youtubeId: null, durationS: null }, saved, usage);
}

/** The saved result of a source's last extraction. */
export async function savedExtraction(sourceId: number): Promise<KbExtraction | null> {
  const stored = await sources.extraction(sourceId);
  if (!stored) return null;
  const video = await sources.video(sourceId);
  if (video) return describe(video, stored.saved, stored.usage);
  const article = await sources.article(sourceId);
  if (!article) return null;
  return describe({ id: article.id, title: article.title, youtubeId: null, durationS: null }, stored.saved, stored.usage);
}

/** Files a source's points under the topics you confirmed. Returns their IDs. */
export async function addToTopics(sourceId: number, chosen: { name: string; aliases: string[] }[]): Promise<number[]> {
  const stored = await sources.extraction(sourceId);
  const tags = stored?.saved.tags ?? [];
  const ids: number[] = [];
  for (const t of chosen) {
    const name = t.name.trim();
    if (name) ids.push(await topics.addSource(sourceId, name, t.aliases, tags));
  }
  if (!ids.length) throw new AiError('Choose at least one topic.');
  await topics.markSourceDone(sourceId);
  return ids;
}

/** Removes citations to points the topic doesn't have. Returns the text and how many went. */
export function cleanCitations(article: string, known: Set<number>): { text: string; dropped: number } {
  let dropped = 0;
  const text = article.replace(/\s*\[(p\d+(?:\s*,\s*p\d+)*)\]/g, (whole, ids: string) => {
    const kept = ids.split(/\s*,\s*/).filter((id) => {
      const ok = known.has(Number(id.slice(1)));
      if (!ok) dropped += 1;
      return ok;
    });
    if (kept.length === ids.split(/\s*,\s*/).length) return whole;
    return kept.length ? ` [${kept.join(', ')}]` : '';
  });
  return { text, dropped };
}

/** Writes a topic's article from all of its points and keeps the previous one. */
export async function writeTopic(ai: Ai, topicId: number, signal?: AbortSignal): Promise<KbWriteResult> {
  const topic = await topics.get(topicId);
  if (!topic) throw new AiError('That topic is no longer in the library.');
  if (!topic.points.length) throw new AiError(`${topic.name} has no points to write from yet.`);

  const reply = await runWithRetry(ai, 'write', {
    system: WRITE_SYSTEM,
    messages: [{
      role: 'user',
      content: writeUser(
        topic.name,
        topic.aliases,
        topic.sources.map((s) => ({ sid: `s${s.id}`, title: s.title, creator: s.creator, published: s.publishedAt })),
        topic.points.map((p) => ({ id: `p${p.id}`, sid: `s${p.sourceId}`, type: p.type, text: p.text, unsure: p.unsure }))
      ),
    }],
    maxTokens: MAX_TOKENS,
    signal,
  });
  const article = reply.text.trim();
  if (!article) throw new AiError('The writing model sent an empty article.');
  const { text, dropped } = cleanCitations(article, new Set(topic.points.map((p) => p.id)));
  const usage = usageOf(reply);
  await topics.saveArticle(topicId, text, usage);
  return { usage, droppedCitations: dropped };
}
