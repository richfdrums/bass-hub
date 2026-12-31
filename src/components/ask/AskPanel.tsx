import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AskAnswerData, AskChatSummary, AskFocus, AskMessage, AskProgress } from '../../shared/ask';
import type { KbErrorCode, KbPoint, KbSource } from '../../shared/kb';
import ArticleBody from '../knowledge/ArticleBody';
import VideoPlayer, { type PlayRequest } from '../knowledge/VideoPlayer';
import { day, usageLine } from '../knowledge/format';
import { focusLabel } from './focus';
import { useDataRefresh } from '../../shared/refresh';

interface Props {
    /** The focus for a new chat, from the screen it was opened on. */
    focus: AskFocus;
    onClose: () => void;
    onOpenSettings: () => void;
}

interface Conversation {
    /** Null until the first question is asked. */
    chatId: string | null;
    focus: AskFocus;
    messages: AskMessage[];
    /** The answer being written, to stop it with. */
    runId: string | null;
}

/**
 * The open conversation outlives the panel, so closing it, even mid-answer,
 * and opening it again finds it where it was. Chats themselves are saved.
 */
let current: Conversation | null = null;
const listeners = new Set<(conversation: Conversation | null) => void>();

function change(update: (c: Conversation | null) => Conversation | null) {
    current = update(current);
    for (const listener of listeners) listener(current);
}

const updateLast = (update: (m: AskMessage) => AskMessage) =>
    change((c) => c && { ...c, messages: [...c.messages.slice(0, -1), update(c.messages[c.messages.length - 1])] });

const CITED = /\[p\d+|\]\(https?:/;

const EXAMPLES: Record<AskFocus['kind'], string[]> = {
    everything: [
        'I have a trip this weekend. What should I plan for?',
        'What should I throw in cold water, with the gear I own?',
    ],
    gear: ['What is missing from my tackle for winter fishing?', 'What should I add to my wishlist next, and why?'],
    trips: ['What patterns show up in my trip notes?', 'Where did I do best, and when?'],
    trip: ['What are good strategies for this trip?', 'What will the weather and tides be for this trip?'],
    library: ['What does my library say about cold-water fishing?', 'Which technique should I learn next?'],
    topic: ['Summarize this in five steps.', 'What do I own that works for this?'],
};

const STEP_ICONS: Record<string, string> = {
    search_trips: 'Trips',
    search_library: 'Library',
    list_gear: 'Gear',
    find_place: 'Map',
    get_forecast: 'Weather',
    get_tides: 'Tides',
    search_web: 'Web',
    web_search: 'Web',
};

const emptyAnswer = (): AskAnswerData => ({ points: [], sources: [], web: [], steps: [], usage: null, state: 'done' });

const Answer = ({
    message,
    running,
    points,
    sources,
    links,
    onCite,
    onOpenSettings,
}: {
    message: AskMessage;
    running: boolean;
    points: KbPoint[];
    sources: KbSource[];
    links: string[];
    onCite: (point: KbPoint, source: KbSource) => void;
    onOpenSettings: () => void;
}) => {
    const data = message.data ?? emptyAnswer();
    const steps = (
        <ul className="ask-steps" aria-label="Looked up">
            {data.steps.map((step, i) => (
                <li key={i}>
                    <span className="ask-step-kind">{STEP_ICONS[step.tool] ?? 'Lookup'}</span>
                    {step.label.replace(/^[^:]+: /, '')}
                </li>
            ))}
        </ul>
    );
    return (
        <div className="ask-answer">
            {data.steps.length > 0 &&
                (running ? (
                    steps
                ) : (
                    // Folded once the answer is written, so it doesn't push the answer down.
                    <details className="ask-steps-done">
                        <summary>
                            Looked up {data.steps.length} thing{data.steps.length === 1 ? '' : 's'}
                        </summary>
                        {steps}
                    </details>
                ))}
            {message.content ? (
                <ArticleBody markdown={message.content} points={points} sources={sources} onCite={onCite} numbered={false} links={links} />
            ) : (
                running && (
                    <p className="kb-progress">
                        <span className="kb-spinner" aria-hidden="true" />
                        <span>{data.steps.length ? 'Looking things up' : 'Thinking'}</span>
                    </p>
                )
            )}
            {data.state === 'stopped' && <p className="kb-meta">Stopped.</p>}
            {data.error && (
                <div className="kb-message failed" role="alert">
                    <span>{data.error.message}</span>
                    {(data.error.code === 'no-key' || data.error.code === 'no-model') && (
                        <button className="kb-link-btn" onClick={onOpenSettings}>
                            Open Settings
                        </button>
                    )}
                </div>
            )}
            {!running && data.web.length > 0 && (
                <details className="ask-web">
                    <summary>
                        {data.web.length} web page{data.web.length === 1 ? '' : 's'}
                    </summary>
                    <ul>
                        {data.web.map((page) => (
                            <li key={page.url}>
                                <a
                                    href={page.url}
                                    className="kb-web-link"
                                    onClick={(event) => {
                                        event.preventDefault();
                                        window.open(page.url, '_blank', 'noopener');
                                    }}
                                >
                                    {page.title}
                                </a>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
            {!running && data.state === 'done' && (
                <p className="kb-meta">
                    {CITED.test(message.content) || data.steps.length ? '' : 'Nothing here is cited from your data or the web. '}
                    {usageLine(data.usage)}
                </p>
            )}
        </div>
    );
};

const History = ({ onOpen, onBack }: { onOpen: (id: string) => void; onBack: () => void }) => {
    const [list, setList] = useState<AskChatSummary[] | null>(null);

    const load = async () => setList(await window.fishingApi.askChats());
    useEffect(() => {
        load();
    }, []);
    useDataRefresh(load); // after a sync

    const remove = async (chat: AskChatSummary) => {
        if (!window.confirm(`Delete “${chat.title}”?`)) return;
        await window.fishingApi.askDeleteChat(chat.id);
        if (current?.chatId === chat.id) change(() => null);
        load();
    };

    return (
        <div className="ask-history">
            <button className="kb-back" onClick={onBack}>
                ← Back to the chat
            </button>
            {list === null ? null : list.length === 0 ? (
                <p className="kb-meta">No saved chats yet.</p>
            ) : (
                <ul>
                    {list.map((chat) => (
                        <li key={chat.id}>
                            <button className="ask-history-item" onClick={() => onOpen(chat.id)}>
                                <span className="ask-history-title">{chat.title}</span>
                                <span className="kb-meta">
                                    {day(chat.updatedAt)} · {focusLabel(chat.focus)}
                                </span>
                            </button>
                            <button className="kb-icon-btn" aria-label={`Delete ${chat.title}`} title="Delete" onClick={() => remove(chat)}>
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
                                </svg>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};

/** Ask AI: a side panel over any screen, starting from what that screen shows. */
const AskPanel = ({ focus, onClose, onOpenSettings }: Props) => {
    const [conversation, setConversation] = useState<Conversation | null>(current);
    const [draft, setDraft] = useState('');
    const [showHistory, setShowHistory] = useState(false);
    const [play, setPlay] = useState<PlayRequest | null>(null);
    const endRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        listeners.add(setConversation);
        return () => {
            listeners.delete(setConversation);
        };
    }, []);

    // A new chat takes the screen's focus; one already under way keeps its own.
    useEffect(() => {
        if (!current || (!current.chatId && !current.messages.length)) change(() => ({ chatId: null, focus, messages: [], runId: null }));
    }, [focus]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const messages = conversation?.messages ?? [];
    const running = Boolean(conversation?.runId);
    const chatFocus = conversation?.focus ?? focus;

    // Citations from every answer stay live, since a follow-up may repeat them.
    const points = useMemo(
        () => [...new Map(messages.flatMap((m) => m.data?.points ?? []).map((p) => [p.id, p])).values()],
        [messages]
    );
    const sources = useMemo(
        () => [...new Map(messages.flatMap((m) => m.data?.sources ?? []).map((s) => [s.id, s])).values()],
        [messages]
    );
    const links = useMemo(() => [...new Set(messages.flatMap((m) => m.data?.web ?? []).map((w) => w.url))], [messages]);

    const newChat = () => {
        change(() => ({ chatId: null, focus, messages: [], runId: null }));
        setShowHistory(false);
        inputRef.current?.focus();
    };

    const openChat = async (id: string) => {
        const chat = await window.fishingApi.askChat(id);
        if (chat) change(() => ({ chatId: chat.id, focus: chat.focus, messages: chat.messages, runId: null }));
        setShowHistory(false);
    };

    const send = async (text: string) => {
        const question = text.trim();
        if (!question || running || !conversation) return;
        const chatId = conversation.chatId ?? crypto.randomUUID();
        const runId = crypto.randomUUID();
        const now = new Date().toISOString();
        setDraft('');
        change((c) =>
            c && {
                ...c,
                chatId,
                runId,
                messages: [
                    ...c.messages,
                    { id: `q-${runId}`, role: 'user', content: question, data: null, createdAt: now },
                    { id: `a-${runId}`, role: 'assistant', content: '', data: emptyAnswer(), createdAt: now },
                ],
            }
        );
        requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }));

        const onProgress = (progress: AskProgress) =>
            updateLast((m) => {
                const data = m.data ?? emptyAnswer();
                switch (progress.type) {
                    case 'text':
                        return { ...m, content: m.content + progress.text };
                    case 'step':
                        return { ...m, data: { ...data, steps: [...data.steps, progress.step] } };
                    case 'cite':
                        return { ...m, data: { ...data, points: [...data.points, ...progress.points], sources: [...data.sources, ...progress.sources] } };
                    case 'web':
                        return { ...m, data: { ...data, web: [...data.web, progress.source] } };
                }
            });

        const fail = (code: KbErrorCode, message: string) =>
            updateLast((m) => ({ ...m, data: { ...(m.data ?? emptyAnswer()), state: 'failed', error: { code, message } } }));
        try {
            const result = await window.fishingApi.askQuestion(runId, chatId, question, conversation.focus, onProgress);
            if (result.ok) updateLast(() => result.value);
            else fail(result.code, result.message);
        } catch (err) {
            fail('failed', `Something went wrong: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            change((c) => c && { ...c, runId: c.runId === runId ? null : c.runId });
        }
    };

    const stop = () => {
        if (conversation?.runId) window.fishingApi.askStop(conversation.runId);
    };

    const onCite = (point: KbPoint, source: KbSource) => {
        if (source.type === 'article') {
            const fragment = point.verified && point.quote ? `#:~:text=${encodeURIComponent(point.quote)}` : '';
            window.open(`${source.url}${fragment}`, '_blank', 'noopener');
        } else if (source.youtubeId) {
            setPlay({ videoId: source.youtubeId, start: point.startS ?? 0, title: source.title, nonce: Date.now() });
        }
    };

    const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // Return sends; Shift-Return starts a new line.
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send(draft);
        }
    };

    return (
        <aside className="ask-panel" aria-label="Ask AI">
            <header className="ask-panel-header">
                <h2>Ask AI</h2>
                <div className="ask-panel-actions">
                    <button className="kb-icon-btn" title="Saved chats" aria-label="Saved chats" onClick={() => setShowHistory((s) => !s)}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />
                        </svg>
                    </button>
                    <button className="kb-icon-btn" title="New chat" aria-label="New chat" onClick={newChat} disabled={running}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 5v14M5 12h14" />
                        </svg>
                    </button>
                    <button className="kb-icon-btn" title="Close" aria-label="Close" onClick={onClose}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                    </button>
                </div>
            </header>

            {showHistory ? (
                <History onOpen={openChat} onBack={() => setShowHistory(false)} />
            ) : (
                <>
                    <div className="ask-focus">
                        <span className="kb-meta">About</span>
                        <span className="ask-focus-chip">
                            {focusLabel(chatFocus)}
                            {!messages.length && chatFocus.kind !== 'everything' && (
                                <button
                                    aria-label="Ask about everything instead"
                                    title="Ask about everything instead"
                                    onClick={() => change((c) => c && { ...c, focus: { kind: 'everything' } })}
                                >
                                    ×
                                </button>
                            )}
                        </span>
                    </div>

                    {play && <VideoPlayer request={play} onClose={() => setPlay(null)} />}

                    <div className="ask-messages">
                        {messages.length === 0 && (
                            <div className="ask-empty">
                                <p>
                                    Ask about your trips, gear and Knowledge Base. It can look up the forecast and tides for a
                                    place and dates, and search the web for recent reports. Chats are saved.
                                </p>
                                <div className="kb-ask-examples">
                                    {EXAMPLES[chatFocus.kind].map((example) => (
                                        <button key={example} className="kb-tag" onClick={() => send(example)}>
                                            {example}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {messages.map((message, i) =>
                            message.role === 'user' ? (
                                <div key={message.id} className="ask-question">
                                    {message.content}
                                </div>
                            ) : (
                                <Answer
                                    key={message.id}
                                    message={message}
                                    running={running && i === messages.length - 1}
                                    points={points}
                                    sources={sources}
                                    links={links}
                                    onCite={onCite}
                                    onOpenSettings={onOpenSettings}
                                />
                            )
                        )}
                        <div ref={endRef} />
                    </div>

                    <form
                        className="ask-composer"
                        onSubmit={(event) => {
                            event.preventDefault();
                            send(draft);
                        }}
                    >
                        <textarea
                            ref={inputRef}
                            className="settings-input"
                            rows={2}
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={onKeyDown}
                            placeholder={messages.length ? 'Ask a follow-up' : 'Ask a question'}
                            aria-label="Question"
                            autoFocus
                        />
                        {running ? (
                            <button type="button" className="btn-secondary" onClick={stop}>
                                Stop
                            </button>
                        ) : (
                            <button type="submit" className="btn-primary" disabled={!draft.trim()}>
                                Ask
                            </button>
                        )}
                    </form>
                </>
            )}
        </aside>
    );
};

export default AskPanel;
