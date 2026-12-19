import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { KbPoint, KbSource, KbTopic } from '../../shared/kb';
import ArticleBody from './ArticleBody';
import VideoPlayer, { type PlayRequest } from './VideoPlayer';
import { day, dollars, elapsed, importApi, length, modelName, published, usageLine } from './format';

interface Props {
    topicId: number;
    onBack: () => void;
    onOpenSettings: () => void;
}

type Busy = { label: string; started: number } | null;

/** The article's details, behind an info button: sources, model, cost and tags. */
interface InfoAction {
    label: string;
    onClick: () => void;
    disabled?: boolean;
}

const ArticleInfo = ({
    lines,
    tags,
    actions = [],
}: {
    lines: (string | false | null | undefined)[];
    tags: string[];
    actions?: InfoAction[];
}) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (!open) return;
        const away = (event: MouseEvent) => {
            if (!ref.current?.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', away);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    return (
        <span className="kb-info" ref={ref}>
            <button
                type="button"
                className="kb-info-btn"
                aria-label="About this article"
                aria-expanded={open}
                title="About this article"
                onClick={() => setOpen((o) => !o)}
            >
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="19" cy="12" r="1.8" />
                </svg>
            </button>
            {open && (
                <span className="kb-info-panel" role="dialog" aria-label="About this article">
                    {lines.filter(Boolean).map((line) => (
                        <span key={line as string} className="kb-info-line">
                            {line}
                        </span>
                    ))}
                    {tags.length > 0 && (
                        <span className="kb-topic-tags">
                            {tags.map((g) => (
                                <span key={g} className="kb-tag small">
                                    {g}
                                </span>
                            ))}
                        </span>
                    )}
                    {actions.length > 0 && (
                        <span className="kb-info-actions">
                            {actions.map((action) => (
                                <button
                                    key={action.label}
                                    type="button"
                                    className="btn-secondary kb-small"
                                    disabled={action.disabled}
                                    onClick={() => {
                                        setOpen(false);
                                        action.onClick();
                                    }}
                                >
                                    {action.label}
                                </button>
                            ))}
                        </span>
                    )}
                </span>
            )}
        </span>
    );
};

const TopicArticle = ({ topicId, onBack, onOpenSettings }: Props) => {
    const [topic, setTopic] = useState<KbTopic | null | undefined>(undefined);
    const [play, setPlay] = useState<PlayRequest | null>(null);
    const [busy, setBusy] = useState<Busy>(null);
    const [now, setNow] = useState(Date.now());
    const [message, setMessage] = useState<{ ok: boolean; text: string; settings?: boolean } | null>(null);
    const [openSource, setOpenSource] = useState<number | null>(null);
    const sourcesRef = useRef<HTMLElement>(null);
    const api = importApi();

    const load = useCallback(async () => {
        try {
            setTopic(await window.fishingApi.kbGetTopic(topicId));
        } catch (err) {
            console.error('Failed to load topic:', err);
            setTopic(null);
        }
    }, [topicId]);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        if (!busy) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [busy]);

    const onCite = useCallback((point: KbPoint, source: KbSource) => {
        if (source.type === 'article') {
            // Opens the page scrolled to the quote, where the browser can find it.
            const fragment = point.verified && point.quote ? `#:~:text=${encodeURIComponent(point.quote)}` : '';
            window.open(`${source.url}${fragment}`, '_blank', 'noopener');
            return;
        }
        if (point.startS === null || !source.youtubeId) {
            // From the description: show it in the source list.
            setOpenSource(source.id);
            sourcesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
        setPlay({ videoId: source.youtubeId, start: point.startS, title: source.title, nonce: Date.now() });
    }, []);

    const write = async () => {
        if (!api || !topic) return;
        setMessage(null);
        setBusy({ label: topic.hasArticle ? 'Rewriting the article' : 'Writing the article', started: Date.now() });
        const result = await api.kbWriteTopic(topic.id);
        setBusy(null);
        if (result.ok) {
            const dropped = result.value.droppedCitations;
            setMessage({
                ok: true,
                text: `Done. ${usageLine(result.value.usage)}${dropped ? `. Removed ${dropped} citation${dropped === 1 ? '' : 's'} to points that don't exist.` : ''}`,
            });
            await load();
        } else if (result.code !== 'cancelled') {
            setMessage({ ok: false, text: result.message, settings: result.code === 'no-key' || result.code === 'no-model' });
        }
    };

    const restore = async () => {
        if (!api || !topic) return;
        if (!window.confirm('Swap this article for the version it replaced? You can swap back the same way.')) return;
        const result = await api.kbRestorePrevious(topic.id);
        setMessage(result.ok ? { ok: true, text: 'Restored the previous version.' } : { ok: false, text: result.message });
        if (result.ok) await load();
    };

    if (topic === undefined) return <div className="kb-view" />;
    if (topic === null) {
        return (
            <div className="kb-view">
                <button className="kb-back" onClick={onBack}>← Knowledge Base</button>
                <p className="empty-state">This topic is no longer in the library.</p>
            </div>
        );
    }

    const number = new Map(topic.sources.map((s, i) => [s.id, i + 1]));
    const cost = dollars(topic.articleUsage?.cost ?? null);

    return (
        <div className="kb-view">
            <button className="kb-back" onClick={onBack}>← Knowledge Base</button>

            <div className="view-header kb-article-header">
                <div className="view-title">
                    <span className="view-eyebrow kb-article-eyebrow">
                        {topic.articleAt && day(topic.articleAt)}
                        <ArticleInfo
                            lines={[
                                `${topic.sourceCount} source${topic.sourceCount === 1 ? '' : 's'}`,
                                topic.article && `Written by ${modelName(topic.articleModel)}${cost ? ` · ${cost}` : ''}`,
                                topic.newSourceCount > 0 &&
                                    `${topic.newSourceCount} source${topic.newSourceCount === 1 ? ' was' : 's were'} added since`,
                            ]}
                            tags={topic.tags}
                            actions={
                                api && topic.hasArticle
                                    ? [
                                          ...(topic.newSourceCount === 0 ? [{ label: 'Rewrite', onClick: write, disabled: Boolean(busy) }] : []),
                                          ...(topic.hasPrevious ? [{ label: 'Restore previous', onClick: restore, disabled: Boolean(busy) }] : []),
                                      ]
                                    : []
                            }
                        />
                    </span>
                    <h1>{topic.name}</h1>
                </div>
                {api && (!topic.hasArticle || topic.newSourceCount > 0) && (
                    <div className="header-actions">
                        <button className="btn-primary" onClick={write} disabled={Boolean(busy)}>
                            {!topic.hasArticle
                                ? 'Write article'
                                : `Update · ${topic.newSourceCount} new source${topic.newSourceCount === 1 ? '' : 's'}`}
                        </button>
                    </div>
                )}
            </div>

            {busy && (
                <div className="kb-progress" role="status">
                    <span className="kb-spinner" />
                    <span>{busy.label}… {elapsed((now - busy.started) / 1000)}. This usually takes a minute or two.</span>
                    <button className="btn-secondary kb-small" onClick={() => api?.kbCancel()}>Cancel</button>
                </div>
            )}
            {message && (
                <div className={`kb-message ${message.ok ? 'ok' : 'failed'}`} role="status">
                    <span>{message.text}</span>
                    {message.settings && (
                        <button className="btn-secondary kb-small" onClick={onOpenSettings}>Open Settings</button>
                    )}
                </div>
            )}

            {play && <VideoPlayer request={play} onClose={() => setPlay(null)} />}

            {topic.article ? (
                <ArticleBody markdown={topic.article} points={topic.points} sources={topic.sources} onCite={onCite} />
            ) : (
                <p className="empty-state">
                    No article yet.{api ? ' Write one from this topic’s points.' : ' Articles are written on the Mac.'}
                </p>
            )}

            <section className="kb-sources" ref={sourcesRef}>
                <h2>Sources</h2>
                <ol>
                    {topic.sources.map((s) => (
                        <li key={s.id} className="kb-source">
                            <span className="kb-cite-source">{number.get(s.id)}</span>
                            <div className="kb-source-body">
                                <div className="kb-source-title">{s.title}</div>
                                <div className="kb-source-meta">
                                    {[s.creator, published(s.publishedAt), length(s.durationS), `${s.pointCount} points`]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </div>
                                <div className="kb-source-actions">
                                    {s.youtubeId && (
                                        <button
                                            className="kb-link-btn"
                                            onClick={() => setPlay({ videoId: s.youtubeId!, start: 0, title: s.title, nonce: Date.now() })}
                                        >
                                            Play
                                        </button>
                                    )}
                                    <a className="kb-link-btn" href={s.url} target="_blank" rel="noopener noreferrer">
                                        {s.type === 'article' ? 'Open the article' : 'Open on YouTube'}
                                    </a>
                                    {s.description && (
                                        <button
                                            className="kb-link-btn"
                                            onClick={() => setOpenSource(openSource === s.id ? null : s.id)}
                                        >
                                            {openSource === s.id ? 'Hide description' : 'Description'}
                                        </button>
                                    )}
                                </div>
                                {openSource === s.id && s.description && <p className="kb-source-description">{s.description}</p>}
                            </div>
                        </li>
                    ))}
                </ol>
                <p className="kb-meta">
                    A “?” after a time means its quote wasn’t found in the captions, so the moment may be off. “desc” points come
                    from the video’s description, and “web” points from an article, which opens at the quote.
                </p>
            </section>
        </div>
    );
};

export default TopicArticle;
