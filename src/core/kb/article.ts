// Fetches a web article's text and details for the knowledge base, with the
// same fetch + cheerio approach as Smart Extract (src/core/extract.ts).

import * as cheerio from 'cheerio';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

/** Below this much text, the page is probably not an article, or hides it behind scripts. */
const MIN_TEXT = 400;

export interface NewArticle {
  url: string;
  title: string;
  creator: string | null;
  publishedAt: string | null;
  description: string;
  /** Paragraphs in order. Headings start with "## ". */
  paragraphs: string[];
  /** YouTube IDs of videos the article embeds or links to, in order. */
  videos: string[];
}

/** A failure with a message ready to show. */
export class ArticleError extends Error {
  constructor(readonly code: 'not-article' | 'unavailable' | 'failed' | 'cancelled', message: string) {
    super(message);
  }
}

/** The URL without its fragment and tracking parameters, so the same page is recognized. */
export function articleUrl(link: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid|gclid|mc_)/i.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** YouTube IDs in iframes and links, in page order, without repeats. */
function youtubeIds($: cheerio.CheerioAPI, root: ReturnType<cheerio.CheerioAPI>): string[] {
  const ids: string[] = [];
  root.find('iframe[src], iframe[data-src], a[href], [data-video-id]').each((_, el) => {
    const $el = $(el);
    const raw = $el.attr('src') || $el.attr('data-src') || $el.attr('href') || '';
    // Embed services such as Embedly carry the YouTube address URL-encoded:
    // cdn.embedly.com/widgets/media.html?src=https%3A%2F%2Fwww.youtube.com%2Fembed%2F...
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
      // Not valid percent-encoding: match it as it is.
    }
    const id =
      value.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/)?.[1] ??
      ($el.attr('data-video-id')?.match(/^[\w-]{11}$/) ? $el.attr('data-video-id') : undefined);
    if (id && !ids.includes(id)) ids.push(id);
  });
  return ids;
}

/** The date part of an ISO timestamp, or null. */
const isoDate = (value: string | undefined) => value?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;

/** Details from JSON-LD, which many blogs include for search engines. */
function jsonLd($: cheerio.CheerioAPI): { author?: string; published?: string; headline?: string } {
  const out: { author?: string; published?: string; headline?: string } = {};
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).text());
      const items = [data, ...(Array.isArray(data) ? data : []), ...(data['@graph'] ?? [])];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (!/Article|BlogPosting|NewsArticle/.test(String(item['@type']))) continue;
        out.headline ??= item.headline;
        out.published ??= item.datePublished;
        const author = Array.isArray(item.author) ? item.author[0] : item.author;
        out.author ??= typeof author === 'string' ? author : author?.name;
      }
    } catch {
      // Broken JSON-LD is common; ignore it.
    }
  });
  return out;
}

export async function fetchArticle(link: string, signal?: AbortSignal): Promise<NewArticle> {
  const url = articleUrl(link);
  if (!url) throw new ArticleError('not-article', 'That isn’t a web address.');

  let response: Response;
  try {
    response = await fetch(url, {
      headers: HEADERS,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
  } catch {
    if (signal?.aborted) throw new ArticleError('cancelled', 'Cancelled.');
    throw new ArticleError('failed', 'Couldn’t reach that page. Check the address and your internet connection.');
  }
  if (response.status === 404 || response.status === 410) throw new ArticleError('unavailable', 'That page doesn’t exist.');
  if (!response.ok) throw new ArticleError('failed', `The site returned an error (${response.status}).`);
  if (!/html/i.test(response.headers.get('content-type') ?? '')) {
    throw new ArticleError('not-article', 'That address isn’t a web page, so there is no article to read.');
  }

  const $ = cheerio.load(await response.text());
  const meta = (name: string) =>
    clean($(`meta[property="${name}"]`).attr('content') || $(`meta[name="${name}"]`).attr('content') || '') || null;
  const ld = jsonLd($);

  // The whole page's videos, before the clutter is removed.
  const videos = youtubeIds($, $('body'));

  $('script, style, noscript, template, svg, form, nav, header, footer, aside, iframe, button').remove();
  $('[role="navigation"], [role="complementary"], [aria-hidden="true"], .comments, #comments, .share, .related').remove();

  // A blog's front page or a category shows several posts: ask for one.
  const posts = $('article').toArray().filter((el) => clean($(el).text()).length >= MIN_TEXT);
  if (posts.length >= 2) {
    throw new ArticleError('not-article', 'That page lists several posts. Open the one you want and paste its link.');
  }

  const candidates = ['[itemprop="articleBody"]', 'article', 'main', '.entry-content', '.post-content', '#content', 'body'];
  let root: ReturnType<cheerio.CheerioAPI> = $('body');
  for (const selector of candidates) {
    // The candidate with the most text, so a short teaser <article> loses to the real one.
    const best = $(selector)
      .toArray()
      .map((el) => $(el))
      .sort((a, b) => b.text().length - a.text().length)[0];
    if (best && clean(best.text()).length >= MIN_TEXT) {
      root = best;
      break;
    }
  }

  const paragraphs: string[] = [];
  root.find('h1, h2, h3, h4, p, li, blockquote, td, figcaption, pre').each((_, el) => {
    const $el = $(el);
    // Skip containers whose text a nested match already gives.
    if ($el.find('p, li, h1, h2, h3, h4').length && !$el.is('li')) return;
    const text = clean($el.text());
    if (!text) return;
    const heading = /^h[1-4]$/i.test(el.tagName);
    paragraphs.push(heading ? `## ${text}` : text);
  });
  const deduped = paragraphs.filter((p, i) => p !== paragraphs[i - 1]);
  const body = deduped.filter((p) => !p.startsWith('## ')).join(' ');
  if (body.length < MIN_TEXT) {
    throw new ArticleError(
      'not-article',
      'Couldn’t find an article on that page. It may be a list of posts, or load its text with scripts Bass Hub doesn’t run.'
    );
  }

  // "Post title — Site name" reads as just the post title.
  const site = meta('og:site_name');
  let title = clean(meta('og:title') || ld.headline || $('title').first().text() || $('h1').first().text()) || url;
  if (site && title.endsWith(site) && title.length > site.length) {
    title = title.slice(0, -site.length).replace(/\s*[-–—|:·]\s*$/, '').trim() || title;
  }

  return {
    url,
    title,
    creator: ld.author || meta('author') || meta('article:author') || meta('og:site_name') || new URL(url).hostname,
    publishedAt: isoDate(meta('article:published_time') ?? undefined) ?? isoDate(ld.published) ?? isoDate($('time[datetime]').first().attr('datetime')),
    description: meta('og:description') || meta('description') || '',
    paragraphs: deduped,
    videos,
  };
}
