// AI providers, the jobs that use them, and the API the Settings card calls.
// Keys never appear here: the page can save one, but can't read it back.

export type AiProvider = 'openrouter' | 'anthropic';

export const AI_PROVIDERS: Record<AiProvider, { label: string; keyPlaceholder: string }> = {
  openrouter: { label: 'OpenRouter', keyPlaceholder: 'sk-or-...' },
  anthropic: { label: 'Anthropic', keyPlaceholder: 'sk-ant-...' },
};

export type AiTask = 'extract' | 'write' | 'ask';

export interface AiTaskInfo {
  label: string;
  description: string;
  /** Row in the settings table, holding an AiModelChoice as JSON. */
  setting: string;
  /** Needs a model that can return data in a fixed format. */
  structured: boolean;
}

export const AI_TASKS: Record<AiTask, AiTaskInfo> = {
  extract: {
    label: 'Data Extraction Model',
    description: 'Pulls the facts out of each video or article.',
    setting: 'ai_extract_model',
    structured: true,
  },
  write: {
    label: 'Writing Model',
    description: 'Turns those facts into topic articles.',
    setting: 'ai_write_model',
    structured: false,
  },
  ask: {
    label: 'Ask AI Model',
    description: 'Answers your questions in chat.',
    setting: 'ai_ask_model',
    structured: false,
  },
};

export interface AiModelChoice {
  provider: AiProvider;
  /** The provider's own model ID. Empty until one is chosen. */
  model: string;
}

/** Reads a stored choice. Anything missing or unreadable counts as not chosen. */
export function parseModelChoice(value: string | null): AiModelChoice {
  try {
    const { provider, model } = JSON.parse(value || '{}');
    if (provider in AI_PROVIDERS && typeof model === 'string') return { provider, model };
  } catch {
    // Not JSON: fall through.
  }
  return { provider: 'openrouter', model: '' };
}

export interface AiModelInfo {
  id: string;
  name: string;
  /** Dollars per million tokens. Null when the provider doesn't say. */
  inputPrice: number | null;
  outputPrice: number | null;
  /** Can return data in a fixed format. Null when the provider doesn't say. */
  structured: boolean | null;
}

export type AiModelList =
  | { ok: true; models: AiModelInfo[] }
  | { ok: false; message: string };

export interface AiResult {
  ok: boolean;
  message: string;
}

/** The last characters of each saved key, or null where none is saved. */
export type AiKeyStatus = Record<AiProvider, string | null>;

/** Keys and models. Both shells; each device keeps its own keys. */
export interface AiApi {
  getAiKeyStatus(): Promise<AiKeyStatus>;
  saveAiKey(provider: AiProvider, key: string): Promise<AiResult>;
  deleteAiKey(provider: AiProvider): Promise<AiResult>;
  /** Checks the saved key with the provider. Free. */
  testAiKey(provider: AiProvider): Promise<AiResult>;
  listAiModels(provider: AiProvider): Promise<AiModelList>;
  /** Sends one tiny request to the model chosen for a task. Costs a fraction of a cent. */
  testAiModel(task: AiTask): Promise<AiResult>;
}
