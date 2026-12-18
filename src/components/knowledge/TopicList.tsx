import React, { useEffect, useMemo, useState } from 'react';
import type { KbTopicSummary } from '../../shared/kb';
import { day } from './format';

interface Props {
    topics: KbTopicSummary[];
    canImport: boolean;
    onOpen: (id: number) => void;
    onImport: () => void;
    onAsk: () => void;
    /** The Mac's import queue, shown under the header. */
    queuePanel?: React.ReactNode;
}

const TopicList = ({ topics, canImport, onOpen, onImport, onAsk, queuePanel }: Props) => {
    const [query, setQuery] = useState('');
    const [matches, setMatches] = useState<number[] | null>(null);
    const [tag, setTag] = useState<string | null>(null);

    // Full-text search over names, other names, articles and points.
    useEffect(() => {
        const q = query.trim();
        if (!q) {
            setMatches(null);
            return;
        }
        let current = true;
        const timer = setTimeout(async () => {
            try {
                const ids = await window.fishingApi.kbSearch(q);
                if (current) setMatches(ids);
            } catch (err) {
                console.error('Search failed:', err);
            }
        }, 200);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [query]);

    /** Tags by how many topics use them, most used first. */
    const tags = useMemo(() => {
        const counts = new Map<string, number>();
        for (const t of topics) for (const g of t.tags) counts.set(g, (counts.get(g) ?? 0) + 1);
        return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g]) => g);
    }, [topics]);

    const shown = useMemo(() => {
        let list = tag ? topics.filter((t) => t.tags.includes(tag)) : topics;
        if (matches) {
            const rank = new Map(matches.map((id, i) => [id, i]));
            list = list.filter((t) => rank.has(t.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
        }
        return list;
    }, [topics, tag, matches]);

    return (
        <div className="kb-view">
            <div className="view-header">
                <div className="view-title">
                    <span className="view-eyebrow">
                        {topics.length} topic{topics.length === 1 ? '' : 's'}
                    </span>
                    <h1>Knowledge Base</h1>
                </div>
                <div className="header-actions">
                    <button className="btn-secondary" onClick={onAsk}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
                        </svg>
                        Ask AI
                    </button>
                    {canImport && (
                        <button className="btn-primary" onClick={onImport}>
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M12 5v14M5 12h14" />
                            </svg>
                            Import
                        </button>
                    )}
                </div>
            </div>

            {queuePanel}

            {topics.length === 0 ? (
                <div className="empty-state kb-empty">
                    <p>No topics yet.</p>
                    <p>
                        {canImport
                            ? 'Import YouTube videos, one at a time or a batch from a channel or playlist, and Bass Hub turns them into topic articles that link back to the moment each fact is said.'
                            : 'Import videos on the Mac, then bring them here with a snapshot.'}
                    </p>
                    {canImport && (
                        <button className="btn-primary" onClick={onImport}>Import videos</button>
                    )}
                </div>
            ) : (
                <>
                    <div className="gear-toolbar kb-toolbar">
                        <div className="kb-tags">
                            {tags.slice(0, 24).map((g) => (
                                <button
                                    key={g}
                                    className={`kb-tag ${tag === g ? 'active' : ''}`}
                                    aria-pressed={tag === g}
                                    onClick={() => setTag(tag === g ? null : g)}
                                >
                                    {g}
                                </button>
                            ))}
                        </div>
                        <label className="search-field">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <circle cx="11" cy="11" r="7" />
                                <path d="M21 21l-4.3-4.3" />
                            </svg>
                            <input
                                type="search"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder="Search topics and articles"
                                aria-label="Search topics and articles"
                            />
                        </label>
                    </div>

                    {shown.length === 0 ? (
                        <p className="empty-state">Nothing matches.</p>
                    ) : (
                        <div className="kb-topic-grid">
                            {shown.map((t) => (
                                <button key={t.id} className="kb-topic-card" onClick={() => onOpen(t.id)}>
                                    <div className="kb-topic-card-head">
                                        <h3>{t.name}</h3>
                                        {t.newSourceCount > 0 && (
                                            <span className="kb-badge">{t.newSourceCount} new</span>
                                        )}
                                        {!t.hasArticle && <span className="kb-badge muted">No article</span>}
                                    </div>
                                    {t.aliases.length > 0 && (
                                        <p className="kb-topic-aliases">Also {t.aliases.slice(0, 4).join(', ')}</p>
                                    )}
                                    <p className="kb-topic-meta">
                                        {t.sourceCount} source{t.sourceCount === 1 ? '' : 's'}
                                        {t.articleAt && ` · updated ${day(t.articleAt)}`}
                                    </p>
                                    {t.tags.length > 0 && (
                                        <div className="kb-topic-tags">
                                            {t.tags.slice(0, 5).map((g) => (
                                                <span key={g} className="kb-tag small">{g}</span>
                                            ))}
                                        </div>
                                    )}
                                </button>
                            ))}
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

export default TopicList;
