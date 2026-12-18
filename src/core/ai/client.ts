// What every AI provider offers, in terms that don't depend on the provider.

import type { AiModelInfo, AiProvider } from '../../shared/ai';

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiRequest {
  system: string;
  messages: AiMessage[];
  /** Includes any hidden reasoning, so leave room for it. */
  maxTokens: number;
  /** JSON Schema. When given, the reply text is JSON that follows it. */
  schema?: Record<string, unknown>;
  /**
   * How hard a model that reasons by default should think. Only OpenRouter
   * uses it; models without reasoning ignore it.
   */
  reasoning?: 'low' | 'medium' | 'high';
  /** Called with each piece of the reply as it arrives. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
}

export interface AiReply {
  text: string;
  /** The model that answered, as the provider names it. */
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Dollars. Null when the provider doesn't report it. */
  cost: number | null;
}

/** A function the model may call. `parameters` is a JSON Schema object. */
export interface AiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** One turn of a conversation that uses tools, in terms that don't depend on the provider. */
export type AiTurn =
  | { role: 'user'; content: string }
  /** `raw` is the provider's own form of the turn, sent back as it came. */
  | { role: 'assistant'; content: string; toolCalls: AiToolCall[]; raw?: unknown }
  | { role: 'tool'; results: { id: string; content: string }[] };

export interface AiChatRequest {
  system: string;
  messages: AiTurn[];
  tools: AiTool[];
  /** Lets an Anthropic model search the web itself, at most this many times. */
  webSearches?: number;
  maxTokens: number;
  onText?: (text: string) => void;
  signal?: AbortSignal;
}

/** A page the reply drew on. */
export interface AiWebSource {
  url: string;
  title: string;
}

/** One reply in a conversation that uses tools: text, calls for tools, or both. */
export interface AiChatReply extends AiReply {
  toolCalls: AiToolCall[];
  /** The reply as the provider gave it, to send back with the tool results. */
  raw: unknown;
  /** The reply stopped partway and wants to be sent back to carry on (Anthropic's pause_turn). */
  paused: boolean;
  web: AiWebSource[];
}

/** What a web search found, written up for the model that asked. */
export interface AiSearchResult {
  text: string;
  sources: AiWebSource[];
  cost: number | null;
}

/** The fetch a client sends its requests with. */
export type Fetch = typeof fetch;

export interface AiClient {
  /** Throws an AiError if the provider rejects the key. */
  checkKey(): Promise<void>;
  listModels(): Promise<AiModelInfo[]>;
  complete(model: string, request: AiRequest): Promise<AiReply>;
  /** One step of a conversation where the model may call tools. */
  chat(model: string, request: AiChatRequest): Promise<AiChatReply>;
  /** Searches the web and writes up what it found. OpenRouter only. */
  searchWeb?(model: string, query: string, signal?: AbortSignal): Promise<AiSearchResult>;
}

/** Where a device keeps its API keys. Never the database: snapshots would carry them. */
export interface AiKeyStore {
  /** The saved key, or null. */
  get(provider: AiProvider): Promise<string | null>;
  set(provider: AiProvider, key: string): Promise<void>;
  remove(provider: AiProvider): Promise<void>;
}

/** A failure whose message is ready to show to the user. */
export class AiError extends Error {
  /** A dropped connection or a stalled host, where trying again may work. */
  readonly retryable: boolean;

  constructor(message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.retryable = options.retryable ?? false;
  }
}

/** Turns a failed HTTP status into something the user can act on. */
export function httpError(provider: string, status: number, detail: string): AiError {
  if (status === 401) return new AiError(`${provider} rejected the API key. Check it and save it again.`);
  if (status === 402) return new AiError(`Your ${provider} account is out of credits.`);
  if (status === 429) return new AiError(`${provider} is limiting requests right now. Try again in a minute.`);
  return new AiError(`${provider} returned an error (${status}): ${detail || 'no details given'}`);
}

export const unreachable = (provider: string): AiError =>
  new AiError(`Couldn't reach ${provider}. Check your internet connection.`, { retryable: true });

export const cutOff = (): AiError =>
  new AiError('The reply was cut off because it reached the length limit.');

export const declined = (): AiError =>
  new AiError('The model declined this request. Try a different model.');
