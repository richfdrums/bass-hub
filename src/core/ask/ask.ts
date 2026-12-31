// Ask AI for the whole app. The screen a chat starts on sets its focus, which
// goes with every question; tools let the model reach everything else: trips,
// the Knowledge Base, gear, forecast, tides and the web. Shared by both shells.

import type { GearItem, Trip } from '../../shared/api';
import type { AskAnswerData, AskApi, AskFocus, AskMessage, AskStep, AskWebSource } from '../../shared/ask';
import type { KbErrorCode, KbPoint, KbResult, KbSource } from '../../shared/kb';
import type { Ai } from '../ai';
import { AiError, type AiTool, type AiTurn } from '../ai/client';
import { gear, trips } from '../db';
import { clock } from '../kb/captions';
import { pointsById, searchForAsk, sourcesById, topics } from '../kb/store';
import { findPlace, forecast, tides } from './conditions';
import { askSystem } from './prompts';
import { chats, titleFor } from './store';

/** Model calls per question, each of which may ask for several tools. */
const MAX_STEPS = 8;
/** Web searches per question. */
const MAX_SEARCHES = 3;
/** Earlier messages sent back with a question, to cap what a long chat costs. */
const HISTORY_MESSAGES = 12;
/** Includes room for a model that reasons first. */
const MAX_TOKENS = 16_000;
/** Library points a search returns. */
const POINT_LIMIT = 40;
/** Articles a library search returns whole, and how much of each. */
const ARTICLE_LIMIT = 2;
const ARTICLE_CHARS = 15_000;

/** Turns a failure into a result the page can act on. */
export function aiFailure(err: unknown): KbResult<never> {
  if (err instanceof AiError) {
    let code: KbErrorCode = 'failed';
    let message = err.message;
    if (/^No .* API key is saved/.test(message)) code = 'no-key';
    else if (/^No model is chosen/.test(message)) code = 'no-model';
    else if (/support tool use|tool_choice|tools? (is|are) not supported/i.test(message)) {
      code = 'no-model';
      message = "The Ask AI model can't look things up (it doesn't support tools). Choose another one in Settings.";
    }
    return { ok: false, code, message };
  }
  console.error('AI step failed:', err);
  return { ok: false, code: 'failed', message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}` };
}

// ---------------------------------------------------------------- Your data

/** "Rods: St. Croix Victory 7'1" · MH · Fast", marked owned or wishlist. */
function gearLine(item: GearItem): string {
  const name = [item.brand, item.model].filter(Boolean).join(' ') || item.description || 'Unnamed';
  const details = [
    item.length, item.power, item.action, item.type, item.size, item.gear_ratio, item.lure_type, item.weight,
    item.line_type, item.test, item.spool_size, item.terminal_type, item.sub_type, item.terminal_size,
    item.terminal_weight, item.color,
  ].filter((d) => d && String(d).trim());
  const count = item.count && item.count > 1 ? ` (${item.count})` : '';
  return `${item.is_wishlist ? 'Wishlist' : 'Owned'} · ${item.category}: ${[name + count, ...details].join(' · ')}`;
}

const tripDates = (t: Trip) =>
  [t.start_date, t.end_date && t.end_date !== t.start_date ? t.end_date : null].filter(Boolean).join(' to ') || 'no dates';

const tripHeadline = (t: Trip) => `Trip ${t.id}: ${t.location}, ${tripDates(t)}`;

function tripDetail(t: Trip): string {
  return [
    tripHeadline(t),
    t.lat != null && t.lng != null ? `Coordinates: ${t.lat}, ${t.lng}` : null,
    t.map_query ? `Map: ${t.map_query}` : null,
    t.total_cost ? `Cost: $${t.total_cost}` : null,
    t.links.length ? `Links: ${t.links.join(', ')}` : null,
    `Notes: ${t.notes?.trim() || 'none'}`,
  ]
    .filter(Boolean)
    .join('\n');
}

const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2);

async function searchTrips(query: string): Promise<string> {
  const all = (await trips.list()).reverse();
  if (!all.length) return 'No trips are saved.';
  const wanted = words(query);
  const matching = wanted.length
    ? all.filter((t) => {
        const text = `${t.location} ${t.map_query ?? ''} ${t.notes ?? ''} ${t.start_date ?? ''}`.toLowerCase();
        return wanted.some((w) => text.includes(w));
      })
    : all;
  if (!matching.length) {
    return `No trips match. All trips, newest first:\n${all.slice(0, 30).map(tripHeadline).join('\n')}`;
  }
  return matching.slice(0, 15).map(tripDetail).join('\n\n');
}

// ------------------------------------------------------------------- Tools

const TOOLS: AiTool[] = [
  {
    name: 'search_trips',
    description: "Searches the angler's saved fishing trips by place, notes or date, newest first, with their notes. An empty query lists every trip.",
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to look for, such as a place or river.' } },
      required: ['query'],
    },
  },
  {
    name: 'search_library',
    description:
      'Searches the Knowledge Base: facts from fishing videos and articles the angler chose, and topic articles written from them. Facts come with IDs to cite as [p12].',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'A technique, bait, season, place or question.' } },
      required: ['query'],
    },
  },
  {
    name: 'list_gear',
    description: "Lists the angler's gear catalog: what they own and their wishlist, with specs.",
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Optional: Rods, Reels, Lures, Terminal Tackle or Fishing Line.' },
      },
    },
  },
  {
    name: 'find_place',
    description: 'Finds a place by name and gives its coordinates, for the forecast and tides. Add the state to narrow it: "Port Royal, Virginia".',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'get_forecast',
    description: 'Daily weather forecast for coordinates and dates, up to 16 days ahead: sky, temperatures, wind, rain, pressure and its trend, sunrise and sunset.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'The place name, for showing what was looked up.' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        end_date: { type: 'string', description: 'YYYY-MM-DD' },
      },
      required: ['place', 'lat', 'lng', 'start_date', 'end_date'],
    },
  },
  {
    name: 'get_tides',
    description: 'High and low tide predictions from the NOAA station nearest the coordinates, for the dates. Says so when the water there is not tidal.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'The place name, for showing what was looked up.' },
        lat: { type: 'number' },
        lng: { type: 'number' },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        end_date: { type: 'string', description: 'YYYY-MM-DD' },
      },
      required: ['place', 'lat', 'lng', 'start_date', 'end_date'],
    },
  },
];

const SEARCH_WEB: AiTool = {
  name: 'search_web',
  description: `Searches the web and summarizes what it finds, with page URLs. For recent fishing reports and current conditions only. At most ${MAX_SEARCHES} searches per question.`,
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'A specific search, such as "Rappahannock River bass fishing report December 2026".' } },
    required: ['query'],
  },
};

const shortDay = (date: unknown) => {
  const d = new Date(`${String(date)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? String(date) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const dayRange = (start: unknown, end: unknown) =>
  start === end || !end ? shortDay(start) : `${shortDay(start)}–${shortDay(end)}`;

// ------------------------------------------------------------------- Focus

async function focusContext(focus: AskFocus, cite: (points: KbPoint[], sources: KbSource[]) => void): Promise<string> {
  const topicNames = async () => (await topics.names()).map((t) => t.name).join(', ') || 'none yet';
  switch (focus.kind) {
    case 'gear':
      return `The angler asked from the Gear Catalog. Their gear:\n${(await gear.list()).map(gearLine).join('\n') || 'none saved'}`;
    case 'trips': {
      const all = (await trips.list()).reverse();
      return `The angler asked from the Trips screen. Their trips, newest first:\n${all.map(tripHeadline).join('\n') || 'none saved'}`;
    }
    case 'trip': {
      const trip = (await trips.list()).find((t) => t.uid === focus.uid);
      return trip
        ? `The angler asked while looking at this trip:\n${tripDetail(trip)}`
        : `The angler asked about a trip that no longer exists (${focus.label}).`;
    }
    case 'library':
      return `The angler asked from the Knowledge Base. Its topics: ${await topicNames()}`;
    case 'topic': {
      const topic = await topics.get(focus.id);
      if (!topic?.article) return `The angler asked while looking at the Knowledge Base topic "${focus.label}". It has no article yet.`;
      cite(topic.points, topic.sources);
      return `The angler asked while reading the Knowledge Base topic "${topic.name}". Its article, whose citations you may reuse:\n<article>\n${topic.article.slice(0, ARTICLE_CHARS)}\n</article>`;
    }
    default: {
      const [allGear, allTrips] = await Promise.all([gear.list(), trips.list()]);
      return [
        'The angler asked from the Dashboard, so anything in the app may matter.',
        `Their gear:\n${allGear.map(gearLine).join('\n') || 'none saved'}`,
        `Their trips, newest first:\n${allTrips.reverse().map(tripHeadline).join('\n') || 'none saved'}`,
        `Knowledge Base topics: ${await topicNames()}`,
      ].join('\n\n');
    }
  }
}

// --------------------------------------------------------------------- Ask

export function createAsk(ai: Ai): AskApi {
  const running = new Map<string, AbortController>();

  async function answer(
    signal: AbortSignal,
    chatId: string,
    question: string,
    focus: AskFocus,
    data: AskAnswerData,
    emit: Parameters<AskApi['askQuestion']>[4]
  ): Promise<string> {
    const pointIds = new Set<number>();
    const sourceIds = new Set<number>();
    const cite = (points: KbPoint[], sources: KbSource[]) => {
      const newPoints = points.filter((p) => !pointIds.has(p.id));
      const newSources = sources.filter((s) => !sourceIds.has(s.id));
      newPoints.forEach((p) => pointIds.add(p.id));
      newSources.forEach((s) => sourceIds.add(s.id));
      data.points.push(...newPoints);
      data.sources.push(...newSources);
      if (newPoints.length || newSources.length) emit({ type: 'cite', points: newPoints, sources: newSources });
    };
    const addWeb = (source: AskWebSource) => {
      if (data.web.some((w) => w.url === source.url)) return;
      data.web.push(source);
      emit({ type: 'web', source });
    };
    const step = (s: AskStep) => {
      data.steps.push(s);
      emit({ type: 'step', step: s });
    };

    // Points cited earlier in the chat stay live, since a follow-up may repeat them.
    const earlier = (await chats.get(chatId))?.messages ?? [];
    for (const m of earlier) if (m.data) cite(m.data.points, m.data.sources);
    for (const m of earlier) for (const w of m.data?.web ?? []) if (!data.web.some((x) => x.url === w.url)) data.web.push(w);

    const now = new Date();
    const today =
      now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) +
      `, ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} (${now.toISOString().slice(0, 10)})`;
    const system = askSystem(today, await focusContext(focus, cite));

    const anthropic = (await ai.provider('ask')) === 'anthropic';
    const tools = anthropic ? TOOLS : [...TOOLS, SEARCH_WEB];
    let searches = 0;

    async function run(name: string, input: Record<string, unknown>): Promise<string> {
      const text = (key: string) => String(input[key] ?? '').trim();
      const num = (key: string) => Number(input[key]);
      switch (name) {
        case 'search_trips':
          step({ tool: name, label: text('query') ? `Your trips: “${text('query')}”` : 'Your trips' });
          return searchTrips(text('query'));
        case 'search_library': {
          step({ tool: name, label: `Knowledge Base: “${text('query')}”` });
          const matches = await searchForAsk(text('query'), POINT_LIMIT, ARTICLE_LIMIT);
          const articles = [];
          for (const id of matches.topicIds) {
            const topic = await topics.get(id);
            if (topic?.article) {
              articles.push(`<article topic="${topic.name}">\n${topic.article.slice(0, ARTICLE_CHARS)}\n</article>`);
              cite(topic.points, topic.sources);
            }
          }
          const points = await pointsById(matches.pointIds);
          const sources = await sourcesById([...new Set(points.map((p) => p.sourceId))]);
          cite(points.map(({ topic: _t, ...p }) => p), sources);
          const titleOf = new Map(sources.map((s) => [s.id, s.title]));
          const lines = points.map(
            (p) =>
              `[p${p.id}] ${p.topic ? `${p.topic} · ` : ''}"${titleOf.get(p.sourceId) ?? 'Unknown source'}"` +
              `${p.startS !== null ? ` at ${clock(p.startS)}` : ''}: ${p.text}${p.unsure ? ` (unsure: ${p.unsure})` : ''}`
          );
          if (!articles.length && !lines.length) return 'Nothing in the Knowledge Base matches.';
          return [...articles, lines.length ? `<points>\n${lines.join('\n')}\n</points>` : ''].join('\n');
        }
        case 'list_gear': {
          const category = text('category').toLowerCase();
          step({ tool: name, label: category ? `Your gear: ${text('category')}` : 'Your gear' });
          const items = (await gear.list()).filter((g) => !category || g.category.toLowerCase().includes(category));
          return items.map(gearLine).join('\n') || 'No gear matches.';
        }
        case 'find_place': {
          const places = await findPlace(text('query'), signal);
          step({ tool: name, label: `Map: ${places[0] ? [places[0].name, places[0].region?.split(', ').pop()].filter(Boolean).join(', ') : text('query')}` });
          if (!places.length) return 'No place by that name.';
          return places.map((p) => `${p.name}, ${p.region ?? ''}, ${p.country ?? ''}: ${p.lat}, ${p.lng}`).join('\n');
        }
        case 'get_forecast':
          step({ tool: name, label: `Forecast: ${text('place')}, ${dayRange(input.start_date, input.end_date)}` });
          return forecast(num('lat'), num('lng'), text('start_date'), text('end_date') || text('start_date'), signal);
        case 'get_tides':
          step({ tool: name, label: `Tides: ${text('place')}, ${dayRange(input.start_date, input.end_date)}` });
          return tides(num('lat'), num('lng'), text('start_date'), text('end_date') || text('start_date'), signal);
        case 'search_web': {
          if (searches >= MAX_SEARCHES) return `Search limit reached: at most ${MAX_SEARCHES} per question. Answer with what you have.`;
          searches += 1;
          step({ tool: name, label: `Web: “${text('query')}”` });
          const result = await ai.searchWeb('ask', text('query'), signal);
          result.sources.forEach(addWeb);
          addCost(result.cost);
          return `${result.text}\n\nPages:\n${result.sources.map((s) => `${s.title}: ${s.url}`).join('\n') || 'none'}`;
        }
        default:
          return `There is no tool called ${name}.`;
      }
    }

    let model = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let cost: number | null = 0;
    function addCost(value: number | null) {
      cost = cost === null || value === null ? null : cost + value;
    }

    const history: AiTurn[] = earlier
      .filter((m) => m.content && (m.role === 'user' || m.data?.state !== 'failed'))
      .slice(-HISTORY_MESSAGES)
      .map((m) => (m.role === 'user' ? { role: 'user', content: m.content } : { role: 'assistant', content: m.content, toolCalls: [] }));
    const messages: AiTurn[] = [...history, { role: 'user', content: question }];
    let text = '';
    const onText = (piece: string) => {
      text += piece;
      emit({ type: 'text', text: piece });
    };

    try {
      for (let n = 1; ; n += 1) {
        const reply = await ai.chat('ask', {
          system,
          messages,
          tools,
          webSearches: anthropic ? MAX_SEARCHES : undefined,
          maxTokens: MAX_TOKENS,
          onText,
          signal,
        });
        model = reply.model;
        inputTokens += reply.inputTokens;
        outputTokens += reply.outputTokens;
        addCost(reply.cost);
        reply.web.forEach(addWeb);
        if (reply.web.length && !data.steps.some((s) => s.tool === 'web_search')) {
          step({ tool: 'web_search', label: 'Web search' });
        }

        if (reply.paused) {
          messages.push({ role: 'assistant', content: reply.text, toolCalls: [], raw: reply.raw });
          continue;
        }
        if (!reply.toolCalls.length) break;
        messages.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls, raw: reply.raw });
        // Text written before a lookup is thinking aloud, not the answer.
        if (text) {
          text += '\n\n';
          emit({ type: 'text', text: '\n\n' });
        }
        const results = [];
        for (const call of reply.toolCalls) {
          let content: string;
          if (n >= MAX_STEPS) content = 'Not run: the lookup limit for this question is reached. Answer now with what you have.';
          else {
            try {
              content = await run(call.name, call.input);
            } catch (err) {
              if (signal.aborted) throw err;
              content = `That lookup failed: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
          results.push({ id: call.id, content });
        }
        messages.push({ role: 'tool', results });
      }
    } finally {
      data.usage = model ? { model, inputTokens, outputTokens, cost } : null;
    }
    return text.trim();
  }

  return {
    askChats: () => chats.list(),
    askChat: (id) => chats.get(id),
    askDeleteChat: (id) => chats.remove(id),

    async askQuestion(runId, chatId, question, focus, onProgress): Promise<KbResult<AskMessage>> {
      const controller = new AbortController();
      running.set(runId, controller);
      const asked = new Date().toISOString();
      const existing = await chats.get(chatId);
      const chatFocus = existing?.focus ?? focus;
      await chats.touch(chatId, existing?.title ?? titleFor(question), chatFocus, asked);
      await chats.addMessage(chatId, { id: crypto.randomUUID(), role: 'user', content: question, data: null, createdAt: asked });

      const data: AskAnswerData = { points: [], sources: [], web: [], steps: [], usage: null, state: 'done' };
      let text = '';
      let partial = '';
      let result: KbResult<AskMessage> | null = null;
      try {
        text = await answer(controller.signal, chatId, question, chatFocus, data, (progress) => {
          if (progress.type === 'text') partial += progress.text;
          onProgress(progress);
        });
      } catch (err) {
        text = partial.trim();
        if (controller.signal.aborted) data.state = 'stopped';
        else {
          const failure = aiFailure(err) as Extract<KbResult<never>, { ok: false }>;
          data.state = 'failed';
          data.error = { code: failure.code, message: failure.message };
        }
      } finally {
        running.delete(runId);
      }

      const message: AskMessage = { id: crypto.randomUUID(), role: 'assistant', content: text, data, createdAt: new Date().toISOString() };
      await chats.addMessage(chatId, message);
      await chats.touch(chatId, '', chatFocus, message.createdAt);
      result = { ok: true, value: message };
      return result;
    },

    async askStop(runId) {
      running.get(runId)?.abort();
    },
  };
}
