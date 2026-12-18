// Anthropic, through its official SDK, which handles streaming and retries.

import Anthropic from '@anthropic-ai/sdk';
import { AiError, cutOff, declined, httpError, unreachable, type AiClient, type AiTurn, type AiWebSource, type Fetch } from './client';

const NAME = 'Anthropic';

/**
 * Dollars per million input and output tokens. Anthropic's API reports
 * neither prices nor cost, so these come from its price list (2026-11).
 * Longest prefix wins; an unlisted model shows tokens without a cost.
 */
const PRICES: [prefix: string, input: number, output: number][] = [
  ['claude-fable-5-2', 8, 40],
  ['claude-fable-5', 10, 50],
  ['claude-mythos-5-2', 8, 40],
  ['claude-mythos-5', 10, 50],
  ['claude-opus-5-5', 4, 20],
  ['claude-opus-5', 5, 25],
  ['claude-opus-4', 5, 25],
  ['claude-sonnet-5', 2, 10],
  ['claude-sonnet-4', 3, 15],
  ['claude-haiku-5-5', 0.1, 0.5],
  ['claude-haiku-4', 1, 5],
];

/** Dollars per web search: $10 per 1,000 (2026-11 price list). */
const SEARCH_PRICE = 0.01;

/** The newer web search tool needs a Claude 4.6 or later model. */
const searchTool = (model: string) =>
  /claude-(opus|sonnet|haiku|fable|mythos)-(4-[6-9]|[5-9])/.test(model) ? 'web_search_20260318' : 'web_search_20250305';

/** A conversation turn in Anthropic's form. Assistant turns go back exactly as they came. */
function toMessage(turn: AiTurn): Anthropic.MessageParam {
  if (turn.role === 'user') return { role: 'user', content: turn.content };
  if (turn.role === 'tool') {
    return {
      role: 'user',
      content: turn.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content })),
    };
  }
  return { role: 'assistant', content: (turn.raw as Anthropic.ContentBlockParam[] | undefined) ?? turn.content };
}

function price(model: string): [number, number] | null {
  const match = PRICES.filter(([prefix]) => model.startsWith(prefix)).sort((a, b) => b[0].length - a[0].length)[0];
  return match ? [match[1], match[2]] : null;
}

/** `send` is given on the iPad, where the app itself is the browser page that calls the API. */
export function anthropicClient(apiKey: string, send?: Fetch): AiClient {
  // Both are set explicitly because the SDK otherwise falls back to environment
  // variables, and the key in Settings is meant to be the only source.
  const client = new Anthropic({
    apiKey,
    baseURL: 'https://api.anthropic.com',
    // The key is the user's own, kept in this device's Keychain, so a page
    // holding it is no leak.
    ...(send && { fetch: send, dangerouslyAllowBrowser: true }),
  });

  /** Runs an SDK call and translates its errors. */
  async function attempt<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      // Our own time limits surface as an abort too, so this covers both.
      if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) {
        throw new AiError(`The request to ${NAME} was stopped or took too long.`);
      }
      if (err instanceof Anthropic.APIConnectionError) throw unreachable(NAME);
      if (err instanceof Anthropic.APIError) throw httpError(NAME, err.status ?? 0, err.apiMessage ?? err.message);
      // A stream cut off partway arrives as a plain network error.
      if (err instanceof Error && /terminated|socket|ECONNRESET|network/i.test(err.message)) {
        throw new AiError(`The connection to ${NAME} dropped partway through the reply.`, { retryable: true });
      }
      throw err;
    }
  }

  return {
    chat: (model, request) =>
      attempt(async () => {
        const tools: Anthropic.ToolUnion[] = request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters as Anthropic.Tool.InputSchema,
        }));
        if (request.webSearches) {
          tools.push({ type: searchTool(model), name: 'web_search', max_uses: request.webSearches } as Anthropic.ToolUnion);
        }
        const stream = client.messages.stream(
          { model, max_tokens: request.maxTokens, system: request.system, messages: request.messages.map(toMessage), tools },
          { signal: request.signal }
        );
        if (request.onText) stream.on('text', request.onText);
        const message = await stream.finalMessage();

        if (message.stop_reason === 'refusal') throw declined();
        if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') throw cutOff();

        const web = new Map<string, AiWebSource>();
        for (const block of message.content) {
          if (block.type !== 'text') continue;
          for (const cite of block.citations ?? []) {
            if (cite.type === 'web_search_result_location') web.set(cite.url, { url: cite.url, title: cite.title || cite.url });
          }
        }
        const rates = price(message.model);
        const { input_tokens: inputTokens, output_tokens: outputTokens } = message.usage;
        const searches = message.usage.server_tool_use?.web_search_requests ?? 0;
        return {
          text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
          model: message.model,
          inputTokens,
          outputTokens,
          cost: rates ? (inputTokens * rates[0] + outputTokens * rates[1]) / 1_000_000 + searches * SEARCH_PRICE : null,
          toolCalls: message.content.flatMap((block) =>
            block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: block.input as Record<string, unknown> }] : []
          ),
          raw: message.content,
          paused: message.stop_reason === 'pause_turn',
          web: [...web.values()],
        };
      }),

    checkKey: () =>
      attempt(async () => {
        await client.models.list({ limit: 1 }, { timeout: 30_000 });
      }),

    listModels: () =>
      attempt(async () => {
        const models = [];
        for await (const m of client.models.list({ limit: 1000 }, { timeout: 30_000 })) {
          // Still listed for the record, but calls to them fail.
          if (m.lifecycle === 'retired') continue;
          models.push({
            id: m.id,
            name: m.display_name,
            inputPrice: price(m.id)?.[0] ?? null,
            outputPrice: price(m.id)?.[1] ?? null,
            structured: m.capabilities?.structured_outputs?.supported ?? null,
          });
        }
        return models;
      }),

    complete: (model, request) =>
      attempt(async () => {
        const stream = client.messages.stream(
          {
            model,
            max_tokens: request.maxTokens,
            system: request.system,
            messages: request.messages,
            ...(request.schema && {
              output_config: { format: { type: 'json_schema' as const, schema: request.schema } },
            }),
          },
          { signal: request.signal }
        );
        if (request.onText) stream.on('text', request.onText);
        const message = await stream.finalMessage();

        if (message.stop_reason === 'refusal') throw declined();
        if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') {
          throw cutOff();
        }
        const rates = price(message.model);
        const { input_tokens: inputTokens, output_tokens: outputTokens } = message.usage;
        return {
          text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
          model: message.model,
          inputTokens,
          outputTokens,
          cost: rates ? (inputTokens * rates[0] + outputTokens * rates[1]) / 1_000_000 : null,
        };
      }),
  };
}
