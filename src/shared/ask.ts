// Ask AI: an assistant for the whole app. Both shells offer it; the Mac runs it
// in the main process, the iPad in the page. Chats are saved on each device and
// merged, never replaced, when a snapshot is imported.

import type { KbErrorCode, KbPoint, KbResult, KbSource, KbUsage } from './kb';

/** What a chat starts from: the screen it was opened on, or everything. */
export type AskFocus =
  | { kind: 'everything' }
  | { kind: 'gear' }
  | { kind: 'trips' }
  | { kind: 'trip'; uid: string; label: string }
  | { kind: 'library' }
  | { kind: 'topic'; id: number; label: string };

/** A page an answer drew on. */
export interface AskWebSource {
  url: string;
  title: string;
}

/** Something the model looked up, as shown under the answer. */
export interface AskStep {
  tool: string;
  label: string;
}

export interface AskAnswerData {
  /** The library's facts the answer may cite, kept with it so old answers keep their chips. */
  points: KbPoint[];
  sources: KbSource[];
  web: AskWebSource[];
  steps: AskStep[];
  usage: KbUsage | null;
  state: 'done' | 'stopped' | 'failed';
  error?: { code: KbErrorCode; message: string };
}

export interface AskMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Assistant messages only. */
  data: AskAnswerData | null;
  createdAt: string;
}

export interface AskChatSummary {
  id: string;
  title: string;
  focus: AskFocus;
  createdAt: string;
  updatedAt: string;
}

export interface AskChat extends AskChatSummary {
  messages: AskMessage[];
}

/** Sent while an answer is being written. */
export type AskProgress =
  | { type: 'text'; text: string }
  | { type: 'step'; step: AskStep }
  | { type: 'cite'; points: KbPoint[]; sources: KbSource[] }
  | { type: 'web'; source: AskWebSource };

export interface AskApi {
  askChats(): Promise<AskChatSummary[]>;
  askChat(id: string): Promise<AskChat | null>;
  askDeleteChat(id: string): Promise<void>;
  /**
   * Answers a question and saves both to the chat, creating the chat when it
   * doesn't exist yet. `runId` is the caller's, to stop the answer with. A
   * stopped or failed answer is saved too, with what it had so far.
   */
  askQuestion(
    runId: string,
    chatId: string,
    question: string,
    focus: AskFocus,
    onProgress: (progress: AskProgress) => void
  ): Promise<KbResult<AskMessage>>;
  askStop(runId: string): Promise<void>;
}
