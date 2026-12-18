// Saved Ask AI chats. They live in the main database, so snapshots carry them,
// but an import merges them instead of replacing them: each device keeps its
// own chats and gains the other's (see dumpChats and mergeChats).

import { platform } from '../platform';
import type { AskAnswerData, AskChat, AskChatSummary, AskFocus, AskMessage } from '../../shared/ask';

const db = () => platform().db;

export const ASK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ask_chats (
    id TEXT PRIMARY KEY,             -- a UUID, so chats from two devices never collide
    title TEXT NOT NULL,
    focus TEXT,                      -- JSON AskFocus
    created_at TEXT NOT NULL,        -- ISO timestamps, compared when merging
    updated_at TEXT NOT NULL,
    deleted_at TEXT                  -- set when deleted, so an import doesn't bring it back
  );
  CREATE TABLE IF NOT EXISTS ask_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL,              -- 'user' or 'assistant'
    content TEXT NOT NULL,
    data TEXT,                       -- JSON AskAnswerData, for answers
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ask_messages_chat ON ask_messages(chat_id, created_at);
`;

interface ChatRow {
  id: string;
  title: string;
  focus: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface MessageRow {
  id: string;
  chat_id: string;
  role: 'user' | 'assistant';
  content: string;
  data: string | null;
  created_at: string;
}

function parse<T>(value: string | null, fallback: T): T {
  try {
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

const toSummary = (row: ChatRow): AskChatSummary => ({
  id: row.id,
  title: row.title,
  focus: parse<AskFocus>(row.focus, { kind: 'everything' }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toMessage = (row: MessageRow): AskMessage => ({
  id: row.id,
  role: row.role,
  content: row.content,
  data: parse<AskAnswerData | null>(row.data, null),
  createdAt: row.created_at,
});

/** A chat's title: its first question, cut at a word near 80 characters. */
export function titleFor(question: string): string {
  const flat = question.replace(/\s+/g, ' ').trim();
  if (flat.length <= 80) return flat;
  const cut = flat.slice(0, 80);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : 80)}…`;
}

export const chats = {
  list: () =>
    db()
      .all<ChatRow>('SELECT * FROM ask_chats WHERE deleted_at IS NULL ORDER BY updated_at DESC')
      .then((rows) => rows.map(toSummary)),

  async get(id: string): Promise<AskChat | null> {
    const row = await db().get<ChatRow>('SELECT * FROM ask_chats WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!row) return null;
    const messages = await db().all<MessageRow>(
      'SELECT * FROM ask_messages WHERE chat_id = ? ORDER BY created_at, rowid',
      [id]
    );
    return { ...toSummary(row), messages: messages.map(toMessage) };
  },

  /** Creates the chat if it's new, and marks it changed. */
  async touch(id: string, title: string, focus: AskFocus, at: string): Promise<void> {
    await db().run(
      `INSERT INTO ask_chats (id, title, focus, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
      [id, title, JSON.stringify(focus), at, at]
    );
  },

  addMessage: (chatId: string, message: AskMessage) =>
    db().run(
      'INSERT INTO ask_messages (id, chat_id, role, content, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [message.id, chatId, message.role, message.content, message.data ? JSON.stringify(message.data) : null, message.createdAt]
    ),

  /** Keeps a marker, so importing a snapshot from before the delete doesn't restore it. */
  async remove(id: string): Promise<void> {
    const at = new Date().toISOString();
    await db().transaction(async () => {
      await db().run('DELETE FROM ask_messages WHERE chat_id = ?', [id]);
      await db().run('UPDATE ask_chats SET deleted_at = ?, updated_at = ? WHERE id = ?', [at, at, id]);
    });
  },
};

export interface ChatDump {
  chats: ChatRow[];
  messages: MessageRow[];
}

/** Everything about chats in the open database, to merge back after an import. */
export async function dumpChats(): Promise<ChatDump> {
  return {
    chats: await db().all<ChatRow>('SELECT * FROM ask_chats'),
    messages: await db().all<MessageRow>('SELECT * FROM ask_messages'),
  };
}

/**
 * Merges chats into the open database. For a chat on both sides, the copy
 * changed last wins its title and deleted marker; messages are never edited,
 * so both sides' messages are kept, unless the chat ends up deleted.
 */
export async function mergeChats(dump: ChatDump): Promise<void> {
  await db().transaction(async () => {
    for (const chat of dump.chats) {
      await db().run(
        `INSERT INTO ask_chats (id, title, focus, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, focus = excluded.focus,
           updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
         WHERE excluded.updated_at > ask_chats.updated_at`,
        [chat.id, chat.title, chat.focus, chat.created_at, chat.updated_at, chat.deleted_at]
      );
    }
    for (const m of dump.messages) {
      await db().run(
        'INSERT OR IGNORE INTO ask_messages (id, chat_id, role, content, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [m.id, m.chat_id, m.role, m.content, m.data, m.created_at]
      );
    }
    await db().run('DELETE FROM ask_messages WHERE chat_id IN (SELECT id FROM ask_chats WHERE deleted_at IS NOT NULL)');
  });
}
