import React, { useEffect, useMemo, useState } from 'react';
import type { KbExtraction } from '../../shared/kb';
import { importApi, length, usageLine } from './format';
import TopicRows, { chosenTopics, rowsFor, type TopicRow } from './TopicRows';

interface Props {
    onBack: () => void;
    /** Called after filing, so the list reloads and shows the articles being written. */
    onFiled: () => void;
}

interface Card {
    extraction: KbExtraction;
    rows: TopicRow[];
    extra: string;
    /** Left for later: not filed this time. */
    skipped: boolean;
    error: string | null;
}

interface PlannedTopic {
    name: string;
    hasArticle: boolean;
    videos: number;
}

const key = (name: string) => name.trim().toLowerCase();

/** Every video read by the queue, with its suggested topics, on one screen. */
const ReviewScreen = ({ onBack, onFiled }: Props) => {
    const api = importApi()!;
    const [cards, setCards] = useState<Card[] | null>(null);
    const [articles, setArticles] = useState<Map<string, { name: string; hasArticle: boolean }>>(new Map());
    /** Existing articles not to update, by topic name. Updating is the default. */
    const [keepAsIs, setKeepAsIs] = useState<Set<string>>(new Set());
    const [filing, setFiling] = useState<string | null>(null);

    useEffect(() => {
        (async () => {
            const [pending, topics] = await Promise.all([api.kbPendingReview(), window.fishingApi.kbListTopics()]);
            const withArticle = new Set(topics.filter((t) => t.hasArticle).map((t) => t.id));
            setArticles(new Map(topics.map((t) => [key(t.name), { name: t.name, hasArticle: t.hasArticle }])));
            setCards(
                pending.map((extraction) => ({
                    extraction,
                    rows: rowsFor(extraction.suggestions, withArticle, `${extraction.sourceId}-`),
                    extra: '',
                    skipped: false,
                    error: null,
                }))
            );
        })().catch((err) => {
            console.error('Failed to load the review:', err);
            setCards([]);
        });
    }, [api]);

    const update = (sourceId: number, change: Partial<Card>) =>
        setCards((cs) => cs && cs.map((c) => (c.extraction.sourceId === sourceId ? { ...c, ...change } : c)));

    const updateRow = (sourceId: number, rowKey: string, change: Partial<TopicRow>) =>
        setCards((cs) =>
            cs &&
            cs.map((c) =>
                c.extraction.sourceId === sourceId
                    ? { ...c, rows: c.rows.map((r) => (r.key === rowKey ? { ...r, ...change } : r)) }
                    : c
            )
        );

    /** The topics this filing touches, merged across videos by name. */
    const planned = useMemo(() => {
        const out = new Map<string, PlannedTopic>();
        for (const card of cards ?? []) {
            if (card.skipped) continue;
            for (const row of chosenTopics(card.rows, card.extra)) {
                const k = key(row.name);
                const known = out.get(k);
                if (known) known.videos += 1;
                else out.set(k, { name: row.name.trim(), hasArticle: articles.get(k)?.hasArticle ?? false, videos: 1 });
            }
        }
        return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
    }, [cards, articles]);

    const filed = (cards ?? []).filter((c) => !c.skipped && chosenTopics(c.rows, c.extra).length);
    const toWrite = planned.filter((t) => !t.hasArticle || !keepAsIs.has(key(t.name)));

    /** Topic names already in the library or on this screen, for typing suggestions. */
    const names = useMemo(() => {
        const byKey = new Map([...articles.values()].map((t) => [key(t.name), t.name]));
        for (const t of planned) if (!byKey.has(key(t.name))) byKey.set(key(t.name), t.name);
        return [...byKey.values()].sort((a, b) => a.localeCompare(b));
    }, [articles, planned]);

    const discard = async (card: Card) => {
        if (!window.confirm(`Remove “${card.extraction.title}” from the library? Its facts are deleted, and you can import it again later.`)) return;
        const result = await api.kbDiscardSource(card.extraction.sourceId);
        if (!result.ok) return update(card.extraction.sourceId, { error: result.message });
        setCards((cs) => cs && cs.filter((c) => c !== card));
        onFiled();
    };

    const fileAll = async () => {
        const ids = new Map<string, number>();
        const done = new Set<number>();
        let failed = false;
        for (const [i, card] of filed.entries()) {
            setFiling(`Filing ${i + 1} of ${filed.length}`);
            const chosen = chosenTopics(card.rows, card.extra);
            const result = await api.kbAddToTopics(
                card.extraction.sourceId,
                chosen.map((r) => ({ name: r.name.trim(), aliases: r.aliases }))
            );
            if (!result.ok) {
                failed = true;
                update(card.extraction.sourceId, { error: result.message });
                continue;
            }
            done.add(card.extraction.sourceId);
            chosen.forEach((r, j) => ids.set(key(r.name), result.value[j]));
        }
        const writes = toWrite
            .filter((t) => ids.has(key(t.name)))
            .map((t) => ({ id: ids.get(key(t.name))!, name: t.name }));
        if (writes.length) await api.kbQueueWrites(writes);
        setFiling(null);
        onFiled();
        if (failed) setCards((cs) => cs && cs.filter((c) => !done.has(c.extraction.sourceId)));
        else onBack();
    };

    if (!cards) return null;

    return (
        <div className="kb-view kb-review">
            <button className="kb-back" onClick={onBack}>← Knowledge Base</button>
            <div className="view-header">
                <div className="view-title">
                    <span className="view-eyebrow">
                        {cards.length} video{cards.length === 1 ? '' : 's'} read
                    </span>
                    <h1>Choose topics</h1>
                </div>
            </div>

            {cards.length === 0 ? (
                <p className="empty-state">Nothing is waiting for review.</p>
            ) : (
                <>
                    <p className="kb-meta kb-review-intro">
                        Tick the topics each video belongs under. Videos that suggest the same topic are filed together,
                        and each topic’s article is written once from all of them. Use “Leave for later” for a video you
                        want to decide on another time.
                    </p>
                    <datalist id="kb-review-names">
                        {names.map((n) => (
                            <option key={n} value={n} />
                        ))}
                    </datalist>

                    <div className="kb-review-cards">
                        {cards.map((card) => {
                            const x = card.extraction;
                            return (
                                <article key={x.sourceId} className={`kb-review-card ${card.skipped ? 'skipped' : ''}`}>
                                    <div className="kb-review-source">
                                        {x.youtubeId && (
                                            <span className="kb-picker-thumb">
                                                <img src={`https://i.ytimg.com/vi/${x.youtubeId}/mqdefault.jpg`} alt="" loading="lazy" />
                                            </span>
                                        )}
                                        <div className="kb-picker-text">
                                            <span className="kb-picker-title">{x.title}</span>
                                            <span className="kb-topic-row-meta">
                                                {[
                                                    length(x.durationS),
                                                    `${x.pointCount} facts`,
                                                    x.pointCount !== x.verifiedCount && `${x.pointCount - x.verifiedCount} without a matching quote`,
                                                    usageLine(x.usage),
                                                ]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </span>
                                        </div>
                                        <div className="kb-review-actions">
                                            <button
                                                className="kb-link-btn"
                                                onClick={() => update(x.sourceId, { skipped: !card.skipped })}
                                            >
                                                {card.skipped ? 'Include' : 'Leave for later'}
                                            </button>
                                            <button className="kb-link-btn" onClick={() => discard(card)}>Remove</button>
                                        </div>
                                    </div>
                                    {card.error && <div className="kb-message failed" role="alert">{card.error}</div>}
                                    {!card.skipped && (
                                        <TopicRows
                                            rows={card.rows}
                                            extra={card.extra}
                                            onRow={(rowKey, change) => updateRow(x.sourceId, rowKey, change)}
                                            onExtra={(extra) => update(x.sourceId, { extra })}
                                            namesListId="kb-review-names"
                                        />
                                    )}
                                </article>
                            );
                        })}
                    </div>

                    <div className="kb-review-footer">
                        <div className="kb-review-plan">
                            <h3>Articles</h3>
                            {planned.length === 0 ? (
                                <p className="kb-meta">No topics chosen.</p>
                            ) : (
                                <ul>
                                    {planned.map((t) => (
                                        <li key={key(t.name)}>
                                            <strong>{t.name}</strong>
                                            <span className="kb-topic-row-meta">
                                                {' '}
                                                {t.videos} video{t.videos === 1 ? '' : 's'} ·{' '}
                                                {t.hasArticle ? 'existing article' : 'new article'}
                                            </span>
                                            {t.hasArticle && (
                                                <label className="kb-topic-row-meta kb-check">
                                                    <input
                                                        type="checkbox"
                                                        checked={!keepAsIs.has(key(t.name))}
                                                        onChange={(e) =>
                                                            setKeepAsIs((s) => {
                                                                const next = new Set(s);
                                                                if (e.target.checked) next.delete(key(t.name));
                                                                else next.add(key(t.name));
                                                                return next;
                                                            })
                                                        }
                                                    />
                                                    Update it (otherwise these show as new sources)
                                                </label>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        <div className="modal-actions">
                            <span className="kb-meta">{filing}</span>
                            <button className="btn-secondary" onClick={onBack} disabled={Boolean(filing)}>Back</button>
                            <button className="btn-primary" onClick={fileAll} disabled={!filed.length || Boolean(filing)}>
                                File {filed.length} video{filed.length === 1 ? '' : 's'}
                                {toWrite.length > 0 && ` and write ${toWrite.length} article${toWrite.length === 1 ? '' : 's'}`}
                            </button>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
};

export default ReviewScreen;
