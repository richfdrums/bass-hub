import React, { useMemo, useState } from 'react';
import type { KbListedVideo, KbVideoList, KbVideoState } from '../../shared/kb';
import { clock } from '../../core/kb/captions';
import { length } from './format';

interface Props {
    list: KbVideoList;
    onCancel: () => void;
    onQueue: (videos: { youtubeId: string; title: string }[]) => void;
    /** The inbox: dismissed videos leave it for good. */
    onDismiss?: (youtubeIds: string[]) => void;
    backLabel?: string;
}

const stateLabel: Record<Exclude<KbVideoState, null>, string> = {
    imported: 'Imported',
    review: 'Waiting for review',
    queued: 'In the queue',
};

const views = new Intl.NumberFormat(undefined, { notation: 'compact' });

/** Pick videos from a channel or playlist to add to the import queue. */
const VideoPicker = ({ list, onCancel, onQueue, onDismiss, backLabel = 'Back' }: Props) => {
    const [filter, setFilter] = useState('');
    const [selected, setSelected] = useState<Set<string>>(new Set());

    const shown = useMemo(() => {
        const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
        return words.length ? list.videos.filter((v) => words.every((w) => v.title.toLowerCase().includes(w))) : list.videos;
    }, [list.videos, filter]);

    const pickable = (v: KbListedVideo) => v.state === null;
    const chosen = list.videos.filter((v) => selected.has(v.youtubeId));
    const minutes = chosen.reduce((sum, v) => sum + (v.durationS ?? 0), 0);
    const imported = list.videos.filter((v) => v.state !== null).length;

    const toggle = (id: string, on: boolean) =>
        setSelected((current) => {
            const next = new Set(current);
            if (on) next.add(id);
            else next.delete(id);
            return next;
        });

    const selectShown = () => setSelected((current) => new Set([...current, ...shown.filter(pickable).map((v) => v.youtubeId)]));

    return (
        <div className="kb-import">
            <p className="modal-subtitle">
                <strong>{list.title}</strong>
                <br />
                {list.videos.length} video{list.videos.length === 1 ? '' : 's'}
                {list.capped && ', the latest ones only'}
                {imported > 0 && ` · ${imported} already in your library or queue`}
            </p>
            <div className="kb-picker-tools">
                <label className="search-field">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="11" cy="11" r="7" />
                        <path d="M21 21l-4.3-4.3" />
                    </svg>
                    <input
                        type="search"
                        autoFocus
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        placeholder="Search these titles"
                        aria-label="Search these titles"
                    />
                </label>
                <button className="btn-secondary" onClick={selectShown} disabled={!shown.some(pickable)}>
                    Select {filter.trim() ? 'matches' : 'all'}
                </button>
                <button className="btn-secondary" onClick={() => setSelected(new Set())} disabled={!selected.size}>
                    Clear
                </button>
            </div>

            <div className="kb-picker-list" role="list">
                {shown.length === 0 && <p className="empty-state">No titles match.</p>}
                {shown.map((v) => (
                    <label key={v.youtubeId} className={`kb-picker-row ${pickable(v) ? '' : 'off'}`} role="listitem">
                        <input
                            type="checkbox"
                            checked={selected.has(v.youtubeId)}
                            disabled={!pickable(v)}
                            onChange={(e) => toggle(v.youtubeId, e.target.checked)}
                        />
                        <span className="kb-picker-thumb">
                            <img src={`https://i.ytimg.com/vi/${v.youtubeId}/mqdefault.jpg`} alt="" loading="lazy" />
                            {v.durationS !== null && <span className="kb-picker-length">{clock(v.durationS)}</span>}
                        </span>
                        <span className="kb-picker-text">
                            <span className="kb-picker-title">{v.title}</span>
                            <span className="kb-topic-row-meta">
                                {[v.views !== null && `${views.format(v.views)} views`, v.state && stateLabel[v.state]]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </span>
                        </span>
                    </label>
                ))}
            </div>

            <div className="modal-actions kb-picker-actions">
                <span className="kb-meta">
                    {chosen.length
                        ? `${chosen.length} selected${minutes ? ` · ${length(minutes)} of video` : ''}`
                        : 'Select the videos to import.'}
                </span>
                <button className="btn-secondary" onClick={onCancel}>{backLabel}</button>
                {onDismiss && (
                    <button
                        className="btn-secondary"
                        disabled={!chosen.length}
                        onClick={() => {
                            onDismiss(chosen.map((v) => v.youtubeId));
                            setSelected(new Set());
                        }}
                    >
                        Dismiss {chosen.length || ''}
                    </button>
                )}
                <button
                    className="btn-primary"
                    disabled={!chosen.length}
                    onClick={() => onQueue(chosen.map((v) => ({ youtubeId: v.youtubeId, title: v.title })))}
                >
                    Add {chosen.length || ''} to the queue
                </button>
            </div>
        </div>
    );
};

export default VideoPicker;
