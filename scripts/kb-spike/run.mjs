// Phase 0 of docs/knowledge-base-plan.md: write a topic article from YouTube
// videos with several models, to judge the quality before building anything.
//
//   node scripts/kb-spike/run.mjs --dry-run                  no key, no cost
//   node scripts/kb-spike/run.mjs                            the Strolling video
//   node scripts/kb-spike/run.mjs --topic X --models a,b URL [URL ...]
//
// A model written as extract+write uses one model for each step, such as
// deepseek/deepseek-v4.1-flash+anthropic/claude-opus-5.5. Each extraction runs
// once per run, however many entries share it. --reuse DIR loads the points
// an earlier run saved in DIR instead of extracting them again.
//
// Needs OPENROUTER_API_KEY in .env, and yt-dlp: $YTDLP, then PATH, then Stem
// Studio's copy. Results go to scripts/kb-spike/out/ (git-ignored).

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import dotenv from 'dotenv';
import { EXTRACT_SCHEMA, EXTRACT_SYSTEM, WRITE_SYSTEM, extractUser, writeUser } from '../../src/core/kb/prompts.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.join(HERE, 'out');
const CACHE = path.join(OUT, 'captions');
dotenv.config({ path: path.join(REPO, '.env'), quiet: true });

const API = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';
// Room for reasoning plus a long list of points. Every model used here allows more.
const MAX_TOKENS = 64_000;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    topic: { type: 'string', default: 'Strolling' },
    models: {
      type: 'string',
      default: 'deepseek/deepseek-v4.1-flash,anthropic/claude-sonnet-5.5,anthropic/claude-opus-5.5,'
        + 'deepseek/deepseek-v4.1-flash+anthropic/claude-opus-5.5',
    },
    'dry-run': { type: 'boolean', default: false },
    reuse: { type: 'string' },
  },
});
const models = opts.models.split(',').map((m) => m.trim()).filter(Boolean);
const pair = (model) => {
  const [extract, write = extract] = model.split('+');
  return { extract, write };
};
const urls = positionals.length ? positionals : ['https://youtu.be/pVyMLdYD6fg'];

// ---------------------------------------------------------------- YouTube

function videoId(url) {
  const id = url.match(/(?:youtu\.be\/|[?&]v=|\/(?:shorts|live|embed)\/)([\w-]{11})(?![\w-])/)?.[1];
  if (!id) throw new Error(`Not a YouTube video URL: ${url}`);
  return id;
}

async function ytdlp(args) {
  const candidates = process.env.YTDLP
    ? [process.env.YTDLP]
    : ['yt-dlp', path.resolve(REPO, '../stem-studio/.venv/bin/yt-dlp')];
  for (const candidate of candidates) {
    try {
      return await promisify(execFile)(candidate, args, { maxBuffer: 64 * 1024 * 1024 });
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`yt-dlp failed: ${err.stderr || err.message}`);
    }
  }
  throw new Error('yt-dlp not found. Set YTDLP to its path.');
}

/** Details and captions for one video, from the cache when we already have them. */
async function loadVideo(url, index) {
  const id = videoId(url);
  const infoFile = path.join(CACHE, `${id}.info.json`);
  const captionFile = () =>
    ['en', 'en-orig'].map((l) => path.join(CACHE, `${id}.${l}.json3`)).find(existsSync);

  if (!existsSync(infoFile) || !captionFile()) {
    mkdirSync(CACHE, { recursive: true });
    await ytdlp([
      '--skip-download', '--no-playlist', '--write-info-json', '--write-subs', '--write-auto-subs',
      '--sub-langs', 'en,en-orig', '--sub-format', 'json3',
      '-o', path.join(CACHE, '%(id)s.%(ext)s'), `https://www.youtube.com/watch?v=${id}`,
    ]);
  }
  if (!captionFile()) throw new Error(`No English captions for ${url}`);

  const info = JSON.parse(readFileSync(infoFile, 'utf8'));
  const words = captionWords(JSON.parse(readFileSync(captionFile(), 'utf8')));
  return {
    sid: `s${index + 1}`,
    id,
    title: info.title,
    creator: info.channel,
    published: (info.upload_date || '').replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'),
    description: info.description || '',
    tags: info.tags || [],
    chapters: (info.chapters || []).map((c) => ({ start: Math.floor(c.start_time), title: c.title })),
    words,
    lines: transcriptLines(words),
  };
}

/** Flattens YouTube's json3 captions to words, each with its time in seconds. */
function captionWords(json3) {
  const words = [];
  for (const event of json3.events || []) {
    for (const seg of event.segs || []) {
      const start = (event.tStartMs + (seg.tOffsetMs || 0)) / 1000;
      for (const text of (seg.utf8 || '').split(/\s+/)) if (text) words.push({ text, start });
    }
  }
  return words;
}

/** Groups words into lines of about 10 seconds, which is cheaper to send than one per caption. */
function transcriptLines(words) {
  const lines = [];
  for (const word of words) {
    const line = lines.at(-1);
    if (line && word.start - line.start < 10) line.text += ` ${word.text}`;
    else lines.push({ start: Math.floor(word.start), text: word.text });
  }
  return lines;
}

const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when a quote said to come from the description really is in it. */
function inDescription(quote, description) {
  const needle = normalize(quote);
  return needle.length >= 12 && normalize(description).includes(needle);
}

/**
 * Finds a quote in the transcript and returns the time it is really spoken, or
 * null. With several matches, the one closest to the model's own guess wins.
 */
function locateQuote(quote, words, guess) {
  const needle = quote.split(/\s+/).map(normalize).filter(Boolean);
  const hay = words.map((w) => ({ key: normalize(w.text), start: w.start })).filter((w) => w.key);
  if (needle.length < 4) return null;
  let best = null;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (!needle.every((key, j) => hay[i + j].key === key)) continue;
    if (best === null || Math.abs(hay[i].start - guess) < Math.abs(best - guess)) best = hay[i].start;
  }
  return best === null ? null : Math.floor(best);
}

// ------------------------------------------------------------- OpenRouter

/** One streamed chat completion. Returns the text with its token counts and cost. */
async function complete(model, system, user, schema) {
  const started = Date.now();
  const response = await fetch(`${API}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: MAX_TOKENS,
      reasoning: { effort: 'medium' },
      stream: true,
      stream_options: { include_usage: true },
      ...(schema && {
        response_format: { type: 'json_schema', json_schema: { name: 'notes', strict: true, schema } },
        provider: { require_parameters: true },
      }),
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    let message = body.slice(0, 300);
    try { message = JSON.parse(body).error.message; } catch { /* not JSON */ }
    throw new Error(`HTTP ${response.status}: ${message}`);
  }

  let text = '';
  let reasoning = '';
  let finish = null;
  let usage = {};
  let buffer = '';
  const decoder = new TextDecoder();
  try {
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      if (event.error) throw new Error(event.error.message);
      text += event.choices?.[0]?.delta?.content || '';
      reasoning += event.choices?.[0]?.delta?.reasoning || '';
      finish = event.choices?.[0]?.finish_reason || finish;
      usage = event.usage || usage;
    }
  }
  } catch (err) {
    err.partial = { text, reasoning, usage };
    throw err;
  }
  if (finish !== 'stop') {
    const err = new Error(`Reply ended early (${finish || 'connection closed'}, `
      + `${usage.completion_tokens ?? '?'} tokens out, ${text.length} characters of reply)`);
    err.partial = { text, reasoning, usage };
    throw err;
  }
  return {
    text,
    tokensIn: usage.prompt_tokens || 0,
    tokensOut: usage.completion_tokens || 0,
    cost: usage.cost || 0,
    seconds: (Date.now() - started) / 1000,
  };
}

// ---------------------------------------------------------------- Article

const clock = (s) =>
  s >= 3600
    ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Turns [p3, p14] into timestamp links. Unknown IDs are dropped and reported. */
function linkCitations(article, points, videos) {
  const byId = new Map(points.map((p) => [p.id, p]));
  const cited = new Set();
  const unknown = [];
  const text = article.replace(/\s*\[(p\d+(?:\s*,\s*p\d+)*)\]/g, (_, ids) => {
    const links = ids.split(/\s*,\s*/).flatMap((id) => {
      const point = byId.get(id);
      if (!point) { unknown.push(id); return []; }
      cited.add(id);
      const video = videos.find((v) => v.sid === point.sid);
      const where = point.from === 'description' ? 'description' : clock(point.start_s);
      const label = videos.length > 1 ? `${video.sid} ${where}` : where;
      const url = point.from === 'description'
        ? `https://www.youtube.com/watch?v=${video.id}`
        : `https://youtu.be/${video.id}?t=${point.start_s}`;
      return `[${label}${point.verified ? '' : '?'}](${url})`;
    });
    return links.length ? ` (${links.join(', ')})` : '';
  });
  return { text, cited, unknown };
}

const fileName = (model) => model.replace(/[^\w.+-]+/g, '_');

/** Extracts points from every video with one model. */
async function extractAll(model, videos, dir) {
  const name = fileName(model);
  const saved = opts.reuse && path.resolve(opts.reuse, `${name}.points.json`);
  if (saved && existsSync(saved)) {
    const { extracts, points } = JSON.parse(readFileSync(saved, 'utf8'));
    writeFileSync(path.join(dir, `${name}.points.json`), JSON.stringify({ extracts, points }, null, 2));
    console.log(`  ${model}: ${points.length} points reused from ${opts.reuse}`);
    return { calls: [], points, extracts };
  }
  const calls = [];
  const points = [];
  const extracts = [];
  for (const video of videos) {
    let reply;
    try {
      reply = await complete(model, EXTRACT_SYSTEM, extractUser(video, video.lines), EXTRACT_SCHEMA);
    } catch (err) {
      if (err.partial) writeFileSync(path.join(dir, `${name}.${video.sid}.partial.json`), JSON.stringify(err.partial, null, 2));
      throw err;
    }
    calls.push(reply);
    // Saved before parsing: a reply we paid for shouldn't be lost to a bug here.
    writeFileSync(path.join(dir, `${name}.${video.sid}.raw.json`), reply.text);
    const extract = JSON.parse(reply.text);
    extracts.push(extract);
    for (const point of extract.points) {
      const fromDescription = point.from === 'description';
      const found = fromDescription ? null : locateQuote(point.quote, video.words, point.start_s);
      points.push({
        ...point,
        id: `p${points.length + 1}`,
        sid: video.sid,
        start_s: fromDescription ? 0 : (found ?? point.start_s),
        verified: fromDescription ? inDescription(point.quote, video.description) : found !== null,
      });
    }
    console.log(`  ${model}: ${extract.points.length} points from ${video.sid}`);
  }
  writeFileSync(path.join(dir, `${name}.points.json`), JSON.stringify({ extracts, points }, null, 2));
  return { calls, points, extracts };
}

const extractions = new Map();

async function runModel(model, videos, dir) {
  const { extract: extractModel, write: writeModel } = pair(model);
  const name = fileName(model);
  if (!extractions.has(extractModel)) extractions.set(extractModel, extractAll(extractModel, videos, dir));
  const extraction = await extractions.get(extractModel);
  const { points, extracts } = extraction;
  // A shared extraction is counted against each entry that uses it.
  const calls = [...extraction.calls];

  const wanted = normalize(opts.topic);
  const aliases = [...new Set(extracts.flatMap((e) => e.topics)
    .filter((t) => normalize(t.name) === wanted)
    .flatMap((t) => t.aliases))];
  const reply = await complete(writeModel, WRITE_SYSTEM, writeUser(opts.topic, aliases, videos, points));
  calls.push(reply);
  const { text, cited, unknown } = linkCitations(reply.text.trim(), points, videos);

  const sum = (key) => calls.reduce((total, call) => total + call[key], 0);
  const stats = {
    model,
    file: `${name}.md`,
    points: points.length,
    verified: points.filter((p) => p.verified).length,
    description: points.filter((p) => p.from === 'description').length,
    unsure: points.filter((p) => p.unsure).length,
    cited: cited.size,
    unknown: unknown.length,
    words: reply.text.split(/\s+/).length,
    tokensIn: sum('tokensIn'),
    tokensOut: sum('tokensOut'),
    cost: sum('cost'),
    seconds: Math.round(sum('seconds')),
  };
  const unique = (values) => [...new Set(values)].join(', ');
  writeFileSync(path.join(dir, stats.file), `# ${opts.topic}

${text}

---

**Sources**
${videos.map((v) => `- ${v.sid}: [${v.title}](https://youtu.be/${v.id}) by ${v.creator}, ${v.published}`).join('\n')}

**Suggested topics:** ${unique(extracts.flatMap((e) => e.topics.map((t) => t.name)))}
**Tags:** ${unique(extracts.flatMap((e) => e.tags))}
**Name fixes:** ${unique(extracts.flatMap((e) => e.corrections.map((c) => `${c.heard} → ${c.meant}`))) || 'none'}

${extractModel === writeModel ? `Written by \`${model}\`` : `Points by \`${extractModel}\`, written by \`${writeModel}\``}. A "?" after a citation means the supporting quote wasn't found in the captions or the description.
`);
  console.log(`  ${model}: article done, $${stats.cost.toFixed(3)}`);
  return stats;
}

// ------------------------------------------------------------------- Main

async function estimate(videos) {
  const { data } = await (await fetch('https://openrouter.ai/api/v1/models')).json();
  // Roughly 4 characters per token. Output is a guess that includes reasoning.
  const read = videos.reduce((n, v) => n + (EXTRACT_SYSTEM + extractUser(v, v.lines)).length / 4, 0) + 4000;
  const written = 9000 * videos.length + 6000;
  console.log(`\nRough estimate: ${Math.round(read)} tokens in, ${written} out per model`);
  for (const model of models) {
    const prices = Object.values(pair(model)).map((id) => data.find((m) => m.id === id)?.pricing);
    console.log(prices.every(Boolean)
      ? `  ${model}: about $${(read * prices[0].prompt + written * prices[1].completion).toFixed(3)}`
      : `  ${model}: not on OpenRouter, check the name`);
  }
}

async function main() {
  const videos = [];
  for (const [i, url] of urls.entries()) {
    const video = await loadVideo(url, i);
    videos.push(video);
    console.log(`${video.sid}: ${video.title} (${video.words.length} words, ${video.chapters.length} chapters)`);
  }
  if (opts['dry-run']) return estimate(videos);
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error('Add OPENROUTER_API_KEY=... to .env, or use --dry-run.');
  }

  const dir = path.join(OUT, new Date().toISOString().slice(0, 19).replace(/:/g, '-'));
  mkdirSync(dir, { recursive: true });
  console.log(`\nWriting "${opts.topic}" with ${models.length} model(s)...`);
  const results = await Promise.allSettled(models.map((m) => runModel(m, videos, dir)));

  const rows = results.map((r, i) => r.status === 'rejected'
    ? `| ${models[i]} | failed: ${r.reason.message.replace(/[|\n]/g, ' ')} | | | | | | | | |`
    : `| [${r.value.model}](${r.value.file}) | ${r.value.words} | ${r.value.points} | ${r.value.description} | ${r.value.unsure} | ${r.value.verified} | ${r.value.cited} | ${r.value.unknown} | $${r.value.cost.toFixed(3)} | ${r.value.seconds}s |`);
  const summary = `# ${opts.topic}: model comparison

A shared extraction's cost and time are counted in each row that uses it.

| Model | Words | Points | From description | Unsure | Quotes found | Points cited | Bad citations | Cost | Time |
|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
  writeFileSync(path.join(dir, 'summary.md'), summary);
  console.log(`\n${summary}\n${path.relative(process.cwd(), dir)}/`);
  if (results.some((r) => r.status === 'rejected')) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exitCode = 1;
});
