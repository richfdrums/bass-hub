// Runs each AI job on the provider and model chosen for it in Settings. The
// choice and the key are read on every call, so a change applies to the next
// one without a restart.

import { AI_PROVIDERS, AI_TASKS, parseModelChoice, type AiApi, type AiProvider, type AiResult, type AiTask } from '../../shared/ai';
import { settings } from '../db';
import { anthropicClient } from './anthropic';
import {
  AiError,
  type AiChatReply, type AiChatRequest, type AiClient, type AiKeyStore, type AiReply, type AiRequest, type AiSearchResult, type Fetch,
} from './client';
import { openRouterClient } from './openrouter';

export interface Ai extends AiApi {
  run(task: AiTask, request: AiRequest): Promise<AiReply>;
  /** One step of a conversation where the model may call tools. */
  chat(task: AiTask, request: AiChatRequest): Promise<AiChatReply>;
  /** The provider chosen for a task. */
  provider(task: AiTask): Promise<AiProvider>;
  /** A web search through OpenRouter, written up by the task's model. */
  searchWeb(task: AiTask, query: string, signal?: AbortSignal): Promise<AiSearchResult>;
}

const CLIENTS: Record<AiProvider, (apiKey: string, send?: Fetch) => AiClient> = {
  openrouter: openRouterClient,
  anthropic: anthropicClient,
};

/** Room for a reasoning model to think before its one-word answer. */
const TEST_TOKENS = 2000;

const TEST_SCHEMA = {
  type: 'object',
  properties: { status: { type: 'string' } },
  required: ['status'],
  additionalProperties: false,
};

/**
 * `send` replaces the global fetch for AI requests. The iPad passes the web
 * view's own fetch, because Capacitor's replacement returns a reply only once
 * it's complete, which would stop answers from streaming.
 */
export function createAi(keys: AiKeyStore, send?: Fetch): Ai {
  async function client(provider: AiProvider): Promise<AiClient> {
    const key = await keys.get(provider);
    if (!key) throw new AiError(`No ${AI_PROVIDERS[provider].label} API key is saved.`);
    return CLIENTS[provider](key, send);
  }

  async function choice(task: AiTask) {
    const chosen = parseModelChoice(await settings.get(AI_TASKS[task].setting));
    if (!chosen.model) throw new AiError(`No model is chosen for ${AI_TASKS[task].label}.`);
    return chosen;
  }

  async function run(task: AiTask, request: AiRequest): Promise<AiReply> {
    const { provider, model } = await choice(task);
    return (await client(provider)).complete(model, request);
  }

  /** Enough of a saved key to tell which one it is. */
  async function hint(provider: AiProvider): Promise<string | null> {
    try {
      return (await keys.get(provider))?.slice(-4) ?? null;
    } catch (err) {
      // Shown as not saved. Saving again reports what's wrong.
      console.error(`Reading the ${provider} key failed:`, err);
      return null;
    }
  }

  return {
    run,

    async chat(task, request) {
      const { provider, model } = await choice(task);
      return (await client(provider)).chat(model, request);
    },

    provider: async (task) => (await choice(task)).provider,

    async searchWeb(task, query, signal) {
      const { provider, model } = await choice(task);
      const search = (await client(provider)).searchWeb;
      if (!search) throw new AiError('Web search here runs through OpenRouter.');
      return search(model, query, signal);
    },

    getAiKeyStatus: async () => ({
      openrouter: await hint('openrouter'),
      anthropic: await hint('anthropic'),
    }),

    saveAiKey: (provider, key) =>
      report(async () => {
        const trimmed = key.trim();
        if (!/^[\x21-\x7e]+$/.test(trimmed)) throw new AiError("That doesn't look like an API key.");
        await keys.set(provider, trimmed);
        return 'Key saved.';
      }),

    deleteAiKey: (provider) =>
      report(async () => {
        await keys.remove(provider);
        return 'Key removed.';
      }),

    testAiKey: (provider) =>
      report(async () => {
        await (await client(provider)).checkKey();
        return 'The key works.';
      }),

    async listAiModels(provider) {
      try {
        const models = await (await client(provider)).listModels();
        return { ok: true, models: models.sort((a, b) => a.name.localeCompare(b.name)) };
      } catch (err) {
        return { ok: false, message: errorMessage(err) };
      }
    },

    testAiModel: (task) =>
      report(async () => {
        const { structured } = AI_TASKS[task];
        const started = Date.now();
        const reply = await run(task, {
          system: 'You are a connection test. Follow the instruction exactly.',
          messages: [{ role: 'user', content: structured ? 'Set status to "OK".' : 'Reply with the single word OK.' }],
          maxTokens: TEST_TOKENS,
          schema: structured ? TEST_SCHEMA : undefined,
          signal: AbortSignal.timeout(90_000),
        });
        if (!reply.text.trim()) throw new AiError('The model sent an empty reply.');
        if (structured && !followsTestSchema(reply.text)) {
          throw new AiError("The model answered, but not in the format data extraction needs. Choose a different one.");
        }
        return `Working. Replied in ${((Date.now() - started) / 1000).toFixed(1)} seconds.`;
      }),
  };
}

function followsTestSchema(text: string): boolean {
  try {
    return typeof JSON.parse(text).status === 'string';
  } catch {
    return false;
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof AiError) return err.message;
  console.error('AI call failed:', err);
  return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
}

/** The page needs an outcome to show, not a rejected IPC call. */
async function report(action: () => Promise<string>): Promise<AiResult> {
  try {
    return { ok: true, message: await action() };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}
