import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { KbAskProgress, KbAskTurn, KbErrorCode, KbPoint, KbSource, KbUsage } from '../../shared/kb';
import ArticleBody from './ArticleBody';
import VideoPlayer, { type PlayRequest } from './VideoPlayer';
import { usageLine } from './format';

interface Turn {
    question: string;
    answer: string;
    points: KbPoint[];
    sources: KbSource[];
    usage: KbUsage | null;
    state: 'running' | 'done' | 'stopped' | 'failed';
    error: { code: KbErrorCode; message: string } | null;
}

interface Props {
    /** Topic names, to suggest questions with. */
    topicNames: string[];
    onBack: () => void;
    onOpenSettings: () => void;
}

/**
 * Nothing is saved, but the conversation outlives this screen, so reading a
 * topic and coming back finds it where it was, even mid-answer. A restart
 * clears it.
 */
let kept: Turn[] = [];
let runningId: string | null = null;
const listeners = new Set<(turns: Turn[]) => void>();

function change(update: (turns: Turn[]) => Turn[]) {
    kept = update(kept);
    for (const listener of listeners) listener(kept);
}

const updateLast = (update: (turn: Turn) => Turn) =>
    change((turns) => [...turns.slice(0, -1), update(turns[turns.length - 1])]);

const CITED = /\[p\d+/;

/** A few questions to start from, using the library's own topics where there are some. */
function examples(topicNames: string[]): string[] {
    const [first, second] = topicNames;
    return [
        first ? `What do I own that works for ${first.toLowerCase()}?` : 'What rods and reels do I own?',
        second ? `When should I reach for ${second.toLowerCase()}?` : 'What should I throw in cold water?',
        'What should I add to my wishlist next, and why?',
    ];
}

/** Ask AI: questions answered from the library and the gear list, with the articles' citations. */
const AskPanel = ({ topicNames, onBack, onOpenSettings }: Props) => {
    const [turns, setTurns] = useState<Turn[]>(kept);
    const [draft, setDraft] = useState('');
    const [play, setPlay] = useState<PlayRequest | null>(null);
    const endRef = useRef<HTMLDivElement>(null);
    const running = turns.some((t) => t.state === 'running');

    useEffect(() => {
        listeners.add(setTurns);
        return () => {
            listeners.delete(setTurns);
        };
    }, []);

    // Citations from earlier answers stay live, since a follow-up may repeat them.
    const points = useMemo(() => [...new Map(turns.flatMap((t) => t.points).map((p) => [p.id, p])).values()], [turns]);
    const sources = useMemo(() => [...new Map(turns.flatMap((t) => t.sources).map((s) => [s.id, s])).values()], [turns]);

    const send = async (text: string) => {
        const question = text.trim();
        if (!question || running) return;
        const history: KbAskTurn[] = turns
            .filter((t) => t.answer && t.state !== 'failed')
            .flatMap((t) => [
                { role: 'user' as const, content: t.question },
                { role: 'assistant' as const, content: t.answer },
            ]);
        const id = crypto.randomUUID();
        runningId = id;
        setDraft('');
        change((prev) => [
            ...prev,
            { question, answer: '', points: [], sources: [], usage: null, state: 'running', error: null },
        ]);
        requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }));

        const onProgress = (progress: KbAskProgress) =>
            updateLast((turn) =>
                progress.type === 'context'
                    ? { ...turn, points: progress.points, sources: progress.sources }
                    : { ...turn, answer: turn.answer + progress.text }
            );

        try {
            const result = await window.fishingApi.kbAsk(id, question, history, onProgress);
            updateLast((turn) => {
                if (result.ok) {
                    const { text, points: cited, sources: from, usage } = result.value;
                    return { ...turn, answer: text, points: cited, sources: from, usage, state: 'done' };
                }
                if (result.code === 'cancelled') return { ...turn, state: 'stopped' };
                return { ...turn, state: 'failed', error: { code: result.code, message: result.message } };
            });
        } catch (err) {
            updateLast((turn) => ({
                ...turn,
                state: 'failed',
                error: { code: 'failed', message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}` },
            }));
        } finally {
            runningId = null;
        }
    };

    const stop = () => {
        if (runningId) window.fishingApi.kbAskStop(runningId);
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
        <div className="kb-view kb-ask">
            <button className="kb-back" onClick={onBack}>
                ← Knowledge Base
            </button>
            <div className="view-header">
                <div className="view-title">
                    <span className="view-eyebrow">Your library and gear</span>
                    <h1>Ask AI</h1>
                </div>
                {turns.length > 0 && (
                    <div className="header-actions">
                        <button className="btn-secondary" onClick={() => change(() => [])} disabled={running}>
                            New chat
                        </button>
                    </div>
                )}
            </div>

            {play && <VideoPlayer request={play} onClose={() => setPlay(null)} />}

            {turns.length === 0 && (
                <div className="kb-ask-empty">
                    <p>
                        Ask about anything in your Knowledge Base or your gear. Answers cite the moments they come from,
                        and say so when they go beyond your library. Nothing is saved: a new chat or a restart clears it.
                    </p>
                    <div className="kb-ask-examples">
                        {examples(topicNames).map((example) => (
                            <button key={example} className="kb-tag" onClick={() => send(example)}>
                                {example}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className="kb-ask-turns">
                {turns.map((turn, i) => (
                    <div key={i} className="kb-ask-turn">
                        <div className="kb-ask-question">{turn.question}</div>
                        <div className="kb-ask-answer">
                            {turn.answer ? (
                                <ArticleBody markdown={turn.answer} points={points} sources={sources} onCite={onCite} numbered={false} />
                            ) : (
                                turn.state === 'running' && (
                                    <p className="kb-progress">
                                        <span className="kb-spinner" aria-hidden="true" />
                                        <span>{turn.sources.length ? 'Thinking' : 'Searching your library'}</span>
                                    </p>
                                )
                            )}
                            {turn.state === 'stopped' && <p className="kb-meta">Stopped.</p>}
                            {turn.error && (
                                <div className="kb-message failed" role="alert">
                                    <span>{turn.error.message}</span>
                                    {(turn.error.code === 'no-key' || turn.error.code === 'no-model') && (
                                        <button className="kb-link-btn" onClick={onOpenSettings}>
                                            Open Settings
                                        </button>
                                    )}
                                </div>
                            )}
                            {turn.state === 'done' && (
                                <p className="kb-meta">
                                    {CITED.test(turn.answer) ? '' : 'Nothing here is cited from your library. '}
                                    {usageLine(turn.usage)}
                                </p>
                            )}
                        </div>
                    </div>
                ))}
                <div ref={endRef} />
            </div>

            <form
                className="kb-ask-composer"
                onSubmit={(event) => {
                    event.preventDefault();
                    send(draft);
                }}
            >
                <textarea
                    className="settings-input"
                    rows={2}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={turns.length ? 'Ask a follow-up' : 'Ask a question'}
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
        </div>
    );
};

export default AskPanel;
