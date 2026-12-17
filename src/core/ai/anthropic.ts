// Anthropic, through its official SDK, which handles streaming and retries.

import Anthropic from '@anthropic-ai/sdk';
import { AiError, cutOff, declined, httpError, unreachable, type AiClient } from './client';

const NAME = 'Anthropic';

export function anthropicClient(apiKey: string): AiClient {
  // Both are set explicitly because the SDK otherwise falls back to environment
  // variables, and the key in Settings is meant to be the only source.
  const client = new Anthropic({ apiKey, baseURL: 'https://api.anthropic.com' });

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
      throw err;
    }
  }

  return {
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
            // Anthropic's API doesn't report prices.
            inputPrice: null,
            outputPrice: null,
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
        const message = await stream.finalMessage();

        if (message.stop_reason === 'refusal') throw declined();
        if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') {
          throw cutOff();
        }
        return {
          text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
          model: message.model,
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          cost: null,
        };
      }),
  };
}
