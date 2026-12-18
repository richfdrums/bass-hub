// OpenRouter, through its OpenAI-compatible API.

import type { AiModelInfo } from '../../shared/ai';
import { AiError, cutOff, declined, httpError, unreachable, type AiClient, type AiReply, type AiRequest, type Fetch } from './client';

const API = 'https://openrouter.ai/api/v1';
const NAME = 'OpenRouter';
const ATTEMPTS = 3;
/** A longer wait than this is reported at once instead of looking like a hang. */
const MAX_WAIT_MS = 20_000;

interface RawModel {
  id: string;
  name?: string;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
  endpoints?: string[];
}

export function openRouterClient(apiKey: string, fetchWith: Fetch = fetch): AiClient {
  /** Retries rate limits, server errors and dropped connections, but only before a reply starts. */
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      let response: Response | null = null;
      try {
        response = await fetchWith(`${API}${path}`, {
          ...init,
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        });
      } catch {
        if (init.signal?.aborted) throw stopped(init.signal);
      }
      if (response?.ok) return response;

      const retryable = !response || response.status === 429 || response.status >= 500;
      const wait = Number(response?.headers.get('retry-after')) * 1000 || 1000 * 2 ** attempt;
      if (!retryable || attempt === ATTEMPTS || wait > MAX_WAIT_MS) {
        if (!response) throw unreachable(NAME);
        throw httpError(NAME, response.status, await errorDetail(response));
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (init.signal?.aborted) throw stopped(init.signal);
    }
  }

  return {
    async checkKey() {
      await send('/key', { signal: AbortSignal.timeout(30_000) });
    },

    async listModels() {
      const response = await send('/models', { signal: AbortSignal.timeout(30_000) });
      const { data } = (await response.json()) as { data: RawModel[] };
      return data
        // Batch-only models are listed too, but can't answer a live request.
        .filter((m) => !m.endpoints || m.endpoints.includes('/api/v1/chat/completions'))
        .map((m): AiModelInfo => ({
          id: m.id,
          name: m.name || m.id,
          inputPrice: perMillion(m.pricing?.prompt),
          outputPrice: perMillion(m.pricing?.completion),
          structured: m.supported_parameters ? m.supported_parameters.includes('structured_outputs') : null,
        }));
    },

    async complete(model, request) {
      const response = await send('/chat/completions', {
        method: 'POST',
        signal: request.signal,
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: request.system }, ...request.messages],
          max_tokens: request.maxTokens,
          stream: true,
          stream_options: { include_usage: true },
          ...(request.reasoning && { reasoning: { effort: request.reasoning } }),
          ...(request.schema && {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'reply', strict: true, schema: request.schema },
            },
            // Only use hosts of this model that honor the schema.
            provider: { require_parameters: true },
          }),
        }),
      });
      return readReply(response, model, request);
    },
  };
}

/** Collects a streamed reply. Streaming keeps long replies from timing out. */
async function readReply(response: Response, model: string, request: AiRequest): Promise<AiReply> {
  const reply: AiReply = { text: '', model, inputTokens: 0, outputTokens: 0, cost: null };
  let finish: string | null = null;
  let buffer = '';
  const decoder = new TextDecoder();
  const reader = response.body!.getReader();

  for (;;) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch {
      throw request.signal?.aborted ? stopped(request.signal) : unreachable(NAME);
    }
    if (chunk.done) break;

    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      // Lines that don't start with "data:" are keep-alive comments.
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;

      const event = JSON.parse(data);
      if (event.error) throw new AiError(`${NAME} stopped partway: ${event.error.message}`, { retryable: true });
      const choice = event.choices?.[0];
      const text: string = choice?.delta?.content ?? '';
      if (text) {
        reply.text += text;
        request.onText?.(text);
      }
      finish = choice?.finish_reason ?? finish;
      reply.model = event.model ?? reply.model;
      if (event.usage) {
        reply.inputTokens = event.usage.prompt_tokens ?? 0;
        reply.outputTokens = event.usage.completion_tokens ?? 0;
        reply.cost = event.usage.cost ?? null;
      }
    }
  }

  if (finish === 'length') throw cutOff();
  if (finish === 'content_filter') throw declined();
  if (finish !== 'stop') {
    throw new AiError(`${NAME} ended the reply early (${finish ?? 'connection closed'}).`, { retryable: true });
  }
  return reply;
}

/** Prices arrive in dollars per token. Routers report -1, meaning it depends on the model they pick. */
function perMillion(price?: string): number | null {
  const value = Number(price);
  return price && value >= 0 ? value * 1_000_000 : null;
}

async function errorDetail(response: Response): Promise<string> {
  const body = await response.text().catch(() => '');
  try {
    return JSON.parse(body).error.message;
  } catch {
    return body.slice(0, 200);
  }
}

function stopped(signal: AbortSignal): AiError {
  return new AiError(
    signal.reason?.name === 'TimeoutError' ? `${NAME} took too long to answer.` : 'Cancelled.'
  );
}
