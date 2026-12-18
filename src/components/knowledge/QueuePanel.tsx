import React, { useEffect, useState } from 'react';
import type { KbQueueItem, KbQueueState } from '../../shared/kb';
import { elapsed, importApi } from './format';

interface Props {
    queue: KbQueueState;
    onReview: () => void;
    onInbox: () => void;
    onOpenSettings: () => void;
}

/** How many waiting items to list before "and N more". */
const SHOWN = 5;

const label = (item: KbQueueItem) => (item.kind === 'write' ? `Write “${item.title}”` : item.title);

/** The import queue and the videos waiting for review, above the topic list. */
const QueuePanel = ({ queue, onReview, onInbox, onOpenSettings }: Props) => {
    const api = importApi()!;
    const [now, setNow] = useState(Date.now());
    const running = queue.items.find((i) => i.state === 'running');
    const failed = queue.items.filter((i) => i.state === 'failed');
    const waiting = queue.items.filter((i) => i.state === 'queued');

    useEffect(() => {
        setNow(Date.now());
        if (!running && !queue.waitingUntil) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [running, queue.waitingUntil]);

    if (!queue.items.length && !queue.reviewCount && !queue.inboxCount) return null;
    const stoppedFor = queue.paused && queue.paused !== 'Paused.' ? queue.paused : null;

    return (
        <section className="kb-queue" aria-label="Import queue">
            {queue.inboxCount > 0 && (
                <div className="kb-queue-review">
                    <span>
                        {queue.inboxCount} new video{queue.inboxCount === 1 ? '' : 's'} from your playlist. Nothing is read
                        until you approve {queue.inboxCount === 1 ? 'it' : 'them'}.
                    </span>
                    <button className="btn-primary kb-small" onClick={onInbox}>Open inbox</button>
                </div>
            )}

            {queue.reviewCount > 0 && (
                <div className="kb-queue-review">
                    <span>
                        {queue.reviewCount} video{queue.reviewCount === 1 ? ' is' : 's are'} read and ready for you to choose
                        {queue.reviewCount === 1 ? ' its' : ' their'} topics.
                    </span>
                    <button className="btn-primary kb-small" onClick={onReview}>Review</button>
                </div>
            )}

            {queue.items.length > 0 && (
                <div className="kb-queue-box">
                    <div className="kb-queue-head">
                        <h3>Import queue</h3>
                        <span className="kb-meta">
                            {[
                                queue.paused ? 'Paused' : running ? 'Running' : queue.waitingUntil ? 'Waiting' : waiting.length ? 'Starting' : null,
                                waiting.length && `${waiting.length} waiting`,
                                failed.length && `${failed.length} failed`,
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </span>
                        <span className="kb-queue-head-actions">
                            {waiting.length > 0 && (
                                <button className="btn-secondary kb-small" onClick={() => api.kbQueueClear()}>Clear waiting</button>
                            )}
                            <button className="btn-secondary kb-small" onClick={() => api.kbQueuePause(!queue.paused)}>
                                {queue.paused ? 'Resume' : 'Pause'}
                            </button>
                        </span>
                    </div>

                    {queue.waitingUntil && !queue.paused && (
                        <div className="kb-message" role="status">
                            <span>
                                YouTube is limiting requests from this Mac. Trying again in{' '}
                                {elapsed(Math.max(0, queue.waitingUntil - now) / 1000)}.
                            </span>
                        </div>
                    )}

                    {stoppedFor && (
                        <div className="kb-message failed" role="alert">
                            <span>Stopped: {stoppedFor}</span>
                            <button className="kb-link-btn" onClick={onOpenSettings}>Open Settings</button>
                        </div>
                    )}

                    <ul className="kb-queue-list">
                        {running && (
                            <li className="kb-queue-item running">
                                <span className="kb-spinner" />
                                <span className="kb-queue-title">{label(running)}</span>
                                <span className="kb-queue-state">
                                    {running.step}
                                    {running.startedAt && ` · ${elapsed(Math.max(0, now - running.startedAt) / 1000)}`}
                                </span>
                                <button className="kb-link-btn" onClick={() => api.kbQueueRemove(running.id)}>Stop</button>
                            </li>
                        )}
                        {failed.map((item) => (
                            <li key={item.id} className="kb-queue-item failed">
                                <span className="kb-queue-mark">!</span>
                                <span className="kb-queue-title">
                                    {label(item)}
                                    <span className="kb-topic-row-meta">{item.error}</span>
                                </span>
                                <button className="kb-link-btn" onClick={() => api.kbQueueRetry(item.id)}>Retry</button>
                                <button className="kb-link-btn" onClick={() => api.kbQueueRemove(item.id)}>Remove</button>
                            </li>
                        ))}
                        {waiting.slice(0, SHOWN).map((item) => (
                            <li key={item.id} className="kb-queue-item">
                                <span className="kb-queue-mark" />
                                <span className="kb-queue-title">{label(item)}</span>
                                <button
                                    className="kb-link-btn"
                                    onClick={() => api.kbQueueRemove(item.id)}
                                    aria-label={`Remove ${item.title} from the queue`}
                                >
                                    Remove
                                </button>
                            </li>
                        ))}
                        {waiting.length > SHOWN && (
                            <li className="kb-queue-item more">and {waiting.length - SHOWN} more</li>
                        )}
                    </ul>
                </div>
            )}
        </section>
    );
};

export default QueuePanel;
