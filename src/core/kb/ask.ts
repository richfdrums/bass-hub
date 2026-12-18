// Ask AI: answers a question from the library and the gear list. Shared by
// both shells; nothing is saved, so a conversation lasts while the page does.

import type { GearItem } from '../../shared/api';
import type { KbAnswer, KbAskApi, KbErrorCode, KbResult } from '../../shared/kb';
import type { Ai } from '../ai';
import { AiError } from '../ai/client';
import { gear } from '../db';
import { clock } from './captions';
import { ASK_SYSTEM, askUser } from './prompts';
import { pointsById, searchForAsk, sourcesById, topics } from './store';

/** Points sent with a question. About 60 tokens each. */
const POINT_LIMIT = 60;
/** Whole articles sent with a question, the best-matching first. */
const ARTICLE_LIMIT = 3;
/** An article longer than this is cut, to keep a question's cost down. */
const ARTICLE_CHARS = 20_000;
/** Earlier turns sent back with a question. */
const HISTORY_TURNS = 12;
/** Includes room for a model that reasons first. */
const MAX_TOKENS = 16_000;

/** Turns an AI failure into a result the page can act on. */
export function aiFailure(err: unknown): KbResult<never> {
  if (err instanceof AiError) {
    let code: KbErrorCode = 'failed';
    if (/^No .* API key is saved/.test(err.message)) code = 'no-key';
    else if (/^No model is chosen/.test(err.message)) code = 'no-model';
    return { ok: false, code, message: err.message };
  }
  console.error('AI step failed:', err);
  return { ok: false, code: 'failed', message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}` };
}

/** One line per item, such as "Rods: St. Croix Victory · 7'1" · MH · Fast". */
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

export function createAsk(ai: Ai): KbAskApi {
  const running = new Map<string, AbortController>();

  return {
    async kbAsk(id, question, history, onProgress): Promise<KbResult<KbAnswer>> {
      const controller = new AbortController();
      running.set(id, controller);
      try {
        // A follow-up such as "and in winter?" says little alone, so the last
        // question helps find what it's about.
        const lastQuestion = [...history].reverse().find((t) => t.role === 'user')?.content ?? '';
        const matches = await searchForAsk(`${question} ${lastQuestion}`, POINT_LIMIT, ARTICLE_LIMIT);

        const articles = [];
        for (const topicId of matches.topicIds) {
          const topic = await topics.get(topicId);
          if (topic?.article) articles.push({ topic: topic.name, markdown: topic.article.slice(0, ARTICLE_CHARS) });
        }
        // Points the articles cite, so their citations show in the answer too.
        const cited = articles.flatMap((a) =>
          [...a.markdown.matchAll(/\[(p\d+(?:\s*,\s*p\d+)*)\]/g)].flatMap((m) => m[1].split(/\s*,\s*/).map((id) => Number(id.slice(1))))
        );
        const listed = await pointsById(matches.pointIds);
        const all = await pointsById([...new Set([...matches.pointIds, ...cited])]);
        const sources = await sourcesById([...new Set(all.map((p) => p.sourceId))]);
        const titleOf = new Map(sources.map((s) => [s.id, s.title]));
        const points = all.map(({ topic: _topic, ...point }) => point);
        onProgress({ type: 'context', points, sources });

        const names = (await topics.names()).map((t) => t.name);
        const content = askUser(
          question,
          names,
          articles,
          listed.map((p) => ({
            id: p.id,
            topic: p.topic,
            source: titleOf.get(p.sourceId) ?? 'Unknown source',
            at: p.startS !== null ? clock(p.startS) : null,
            text: p.text,
            unsure: p.unsure,
          })),
          (await gear.list()).map(gearLine)
        );

        const reply = await ai.run('ask', {
          system: ASK_SYSTEM,
          messages: [...history.slice(-HISTORY_TURNS), { role: 'user', content }],
          maxTokens: MAX_TOKENS,
          onText: (text) => onProgress({ type: 'text', text }),
          signal: controller.signal,
        });
        return {
          ok: true,
          value: {
            text: reply.text,
            points,
            sources,
            usage: { model: reply.model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, cost: reply.cost },
          },
        };
      } catch (err) {
        if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: 'Stopped.' };
        return aiFailure(err);
      } finally {
        running.delete(id);
      }
    },

    async kbAskStop(id) {
      running.get(id)?.abort();
    },
  };
}
