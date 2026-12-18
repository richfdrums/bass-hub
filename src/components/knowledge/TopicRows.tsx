import React from 'react';
import type { KbSuggestion } from '../../shared/kb';

/** One suggested topic, as you edit it before filing. */
export interface TopicRow {
    key: string;
    checked: boolean;
    name: string;
    aliases: string[];
    existingTopicId: number | null;
    /** The existing topic already has an article, so it is only updated if asked. */
    hasArticle: boolean;
    rewrite: boolean;
}

/** Rows for a source's suggestions: the first and any existing topics start ticked. */
export const rowsFor = (suggestions: KbSuggestion[], withArticle: Set<number>, prefix = 's'): TopicRow[] =>
    suggestions.map((s, i) => ({
        key: `${prefix}${i}`,
        checked: i === 0 || s.existingTopicId !== null,
        name: s.name,
        aliases: s.aliases,
        existingTopicId: s.existingTopicId,
        hasArticle: s.existingTopicId !== null && withArticle.has(s.existingTopicId),
        rewrite: false,
    }));

/** The ticked rows plus the typed-in extra topic, ready for kbAddToTopics. */
export function chosenTopics(rows: TopicRow[], extra: string): TopicRow[] {
    const chosen = rows.filter((r) => r.checked && r.name.trim());
    if (extra.trim()) {
        chosen.push({ key: 'extra', checked: true, name: extra.trim(), aliases: [], existingTopicId: null, hasArticle: false, rewrite: false });
    }
    return chosen;
}

interface Props {
    rows: TopicRow[];
    extra: string;
    onRow: (key: string, change: Partial<TopicRow>) => void;
    onExtra: (value: string) => void;
    /** Offer to update an existing topic's article from this source alone. */
    offerRewrite?: boolean;
    /** A datalist of topic names to suggest while typing. */
    namesListId?: string;
}

const TopicRows = ({ rows, extra, onRow, onExtra, offerRewrite = false, namesListId }: Props) => (
    <div className="kb-topic-rows">
        {rows.map((row) => (
            <div key={row.key} className={`kb-topic-row ${row.checked ? '' : 'off'}`}>
                <input
                    type="checkbox"
                    checked={row.checked}
                    onChange={(e) => onRow(row.key, { checked: e.target.checked })}
                    aria-label={`Use ${row.name}`}
                />
                <div className="kb-topic-row-body">
                    <input
                        className="settings-input"
                        value={row.name}
                        list={namesListId}
                        onChange={(e) => onRow(row.key, { name: e.target.value })}
                        disabled={!row.checked}
                    />
                    <div className="kb-topic-row-meta">
                        {row.existingTopicId !== null ? 'Adds to your existing topic' : 'New topic'}
                        {row.aliases.length > 0 && ` · also called ${row.aliases.join(', ')}`}
                    </div>
                    {offerRewrite && row.checked && row.hasArticle && (
                        <label className="kb-topic-row-meta kb-check">
                            <input
                                type="checkbox"
                                checked={row.rewrite}
                                onChange={(e) => onRow(row.key, { rewrite: e.target.checked })}
                            />
                            Update its article now (otherwise it shows as a new source)
                        </label>
                    )}
                </div>
            </div>
        ))}
        <div className="kb-topic-row">
            <span className="kb-topic-row-plus">+</span>
            <input
                className="settings-input"
                value={extra}
                list={namesListId}
                placeholder="Another topic"
                onChange={(e) => onExtra(e.target.value)}
            />
        </div>
    </div>
);

export default TopicRows;
