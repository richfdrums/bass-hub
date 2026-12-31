import React, { useEffect, useState } from 'react';
import Modal from '../Modal.jsx';
import { useEditingGuard } from '../../shared/editing';
import type { KbErrorCode, KbExtraction, KbUsage, KbVideoList } from '../../shared/kb';
import { dollars, elapsed, importApi, usageLine } from './format';
import TopicRows, { chosenTopics, rowsFor, type TopicRow as Row } from './TopicRows';
import VideoPicker from './VideoPicker';

interface Props {
    onClose: () => void;
    onOpenTopic: (id: number) => void;
    onOpenSettings: () => void;
    /** Called whenever the library changed, so the list can reload. */
    onChanged: () => void;
}

interface Written {
    id: number;
    name: string;
    usage: KbUsage | null;
    note?: string;
}

type Phase =
    | { kind: 'url' }
    | { kind: 'busy'; label: string; started: number; note: string }
    | { kind: 'pick'; list: KbVideoList }
    | { kind: 'queued'; added: number; skipped: number }
    | { kind: 'embeds'; sourceId: number; title: string; videos: string[] }
    | { kind: 'confirm'; extraction: KbExtraction; rows: Row[]; extra: string }
    | { kind: 'done'; extractUsage: KbUsage | null; written: Written[]; filed: { id: number; name: string }[] }
    | { kind: 'error'; message: string; code: KbErrorCode; actions: { label: string; run: () => void }[] };

/** The summed cost, or a note when any call's cost wasn't reported. */
function totalCost(usages: (KbUsage | null)[]): string {
    const known = usages.filter((u): u is KbUsage => Boolean(u));
    if (known.some((u) => u.cost === null)) return 'not reported by the provider';
    return dollars(known.reduce((sum, u) => sum + (u.cost ?? 0), 0)) ?? '';
}

/** A channel or playlist link, as opposed to one video. */
export const isListLink = (url: string) =>
    /[?&]list=/.test(url) || /youtube\.com\/(@|channel\/|c\/|user\/)/i.test(url);

/** Any YouTube address; the rest are read as web articles. */
const isYouTube = (url: string) => /^(https?:\/\/)?([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(url.trim());

/** How many embedded videos to offer before leaving the rest out. */
const EMBEDS_SHOWN = 4;

const ImportDialog = ({ onClose, onOpenTopic, onOpenSettings, onChanged }: Props) => {
    const api = importApi()!;
    const [url, setUrl] = useState('');
    useEditingGuard(true);
    const [phase, setPhase] = useState<Phase>({ kind: 'url' });
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        if (phase.kind !== 'busy') return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [phase.kind]);

    const busy = (label: string, note = 'Reading a video usually takes one to two minutes, and so does writing an article.') => {
        setNow(Date.now());
        setPhase({ kind: 'busy', label, started: Date.now(), note });
    };

    /** Shows a failure with the next steps that make sense for it. */
    const fail = (code: KbErrorCode, message: string, retry?: () => void, sourceId?: number) => {
        if (code === 'cancelled') {
            setPhase({ kind: 'url' });
            return;
        }
        const actions: { label: string; run: () => void }[] = [];
        if (code === 'no-key' || code === 'no-model') actions.push({ label: 'Open Settings', run: onOpenSettings });
        if (code === 'exists' && sourceId) actions.push({ label: 'Read it again', run: () => extract(sourceId) });
        if (retry && ['failed', 'ytdlp', 'rate-limited'].includes(code)) actions.push({ label: 'Try again', run: retry });
        actions.push({ label: 'Back', run: () => setPhase({ kind: 'url' }) });
        setPhase({ kind: 'error', code, message, actions });
    };

    const start = async (link = url) => {
        if (isListLink(link)) return listVideos();
        if (!isYouTube(link)) return importArticle();
        const status = await api.kbYtdlpStatus();
        busy(status.installed ? 'Fetching the video’s captions' : 'Installing yt-dlp and fetching the captions');
        const fetched = await api.kbFetchVideo(link);
        if (!fetched.ok) return fail(fetched.code, fetched.message, () => start(link), fetched.sourceId);
        onChanged();
        if (fetched.value.status === 'extracted') {
            const saved = await api.kbGetExtraction(fetched.value.sourceId);
            if (saved.ok) return confirm(saved.value);
        }
        await extract(fetched.value.sourceId);
    };

    const importArticle = async () => {
        busy('Fetching the article', 'This usually takes a few seconds.');
        const fetched = await api.kbFetchArticle(url);
        if (!fetched.ok) return fail(fetched.code, fetched.message, importArticle, fetched.sourceId);
        onChanged();
        const { sourceId, title, status, videos } = fetched.value;
        if (status === 'fetched' && videos.length) return setPhase({ kind: 'embeds', sourceId, title, videos });
        if (status === 'extracted') {
            const saved = await api.kbGetExtraction(sourceId);
            if (saved.ok) return confirm(saved.value);
        }
        await extract(sourceId);
    };

    /** Imports an embedded video in place of the article, which is removed again. */
    const importEmbedded = async (articleId: number, videoId: string) => {
        await api.kbDiscardSource(articleId);
        const link = `https://www.youtube.com/watch?v=${videoId}`;
        setUrl(link);
        await start(link);
    };

    const listVideos = async () => {
        busy('Listing the videos', 'A long channel takes up to about 10 seconds.');
        const listed = await api.kbListVideos(url);
        if (!listed.ok) return fail(listed.code, listed.message, listVideos);
        if (!listed.value.videos.length) return fail('failed', 'That channel or playlist has no videos to import.');
        setPhase({ kind: 'pick', list: listed.value });
    };

    const queueVideos = async (videos: { youtubeId: string; title: string }[]) => {
        const { added } = await api.kbQueueVideos(videos);
        setPhase({ kind: 'queued', added, skipped: videos.length - added });
        onChanged();
    };

    const extract = async (sourceId: number) => {
        busy('Reading it and pulling out the facts');
        const result = await api.kbExtract(sourceId);
        if (!result.ok) return fail(result.code, result.message, () => extract(sourceId));
        await confirm(result.value);
    };

    const confirm = async (extraction: KbExtraction) => {
        const topics = await window.fishingApi.kbListTopics();
        const withArticle = new Set(topics.filter((t) => t.hasArticle).map((t) => t.id));
        const rows = rowsFor(extraction.suggestions, withArticle);
        setPhase({ kind: 'confirm', extraction, rows, extra: '' });
    };

    const file = async (extraction: KbExtraction, rows: Row[], extra: string) => {
        const chosen = chosenTopics(rows, extra);
        if (!chosen.length) return;
        busy('Saving the topics');
        const added = await api.kbAddToTopics(extraction.sourceId, chosen.map((r) => ({ name: r.name.trim(), aliases: r.aliases })));
        if (!added.ok) return fail(added.code, added.message);
        onChanged();
        const targets = chosen.map((r, i) => ({ id: added.value[i], name: r.name.trim(), write: !r.hasArticle || r.rewrite }));
        await writeAll(extraction.usage, targets, []);
    };

    /** Writes each topic in turn. A failure keeps what is done and offers to carry on. */
    const writeAll = async (
        extractUsage: KbUsage | null,
        targets: { id: number; name: string; write: boolean }[],
        written: Written[]
    ) => {
        const queue = targets.filter((t) => t.write && !written.some((w) => w.id === t.id));
        const toWrite = targets.filter((t) => t.write).length;
        for (const target of queue) {
            busy(`Writing “${target.name}”${toWrite > 1 ? ` (${written.length + 1} of ${toWrite})` : ''}`);
            const result = await api.kbWriteTopic(target.id);
            if (!result.ok) {
                if (result.code === 'cancelled') break;
                return fail(result.code, `The topics are saved, but “${target.name}” wasn’t written: ${result.message}`, () =>
                    writeAll(extractUsage, targets, written)
                );
            }
            const dropped = result.value.droppedCitations;
            written.push({
                id: target.id,
                name: target.name,
                usage: result.value.usage,
                note: dropped ? `Removed ${dropped} citation${dropped === 1 ? '' : 's'} to points that don’t exist.` : undefined,
            });
            onChanged();
        }
        const filed = targets.filter((t) => !written.some((w) => w.id === t.id)).map(({ id, name }) => ({ id, name }));
        setPhase({ kind: 'done', extractUsage, written, filed });
    };

    const updateRow = (key: string, change: Partial<Row>) =>
        setPhase((p) => (p.kind === 'confirm' ? { ...p, rows: p.rows.map((r) => (r.key === key ? { ...r, ...change } : r)) } : p));

    const close = () => {
        if (phase.kind === 'busy') api.kbCancel();
        onClose();
    };

    return (
        <Modal isOpen onClose={phase.kind === 'busy' ? () => {} : close} title="Import" size="large">
            {phase.kind === 'url' && (
                <form
                    className="kb-import"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (url.trim()) start(url);
                    }}
                >
                    <p className="modal-subtitle">
                        Paste a link to a YouTube video, playlist or channel, or to an article on the web. Bass Hub reads
                        it, pulls out the facts, and files them under topics you confirm.
                    </p>
                    <input
                        className="settings-input"
                        autoFocus
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="A YouTube video, playlist or channel, or a web article"
                    />
                    <div className="modal-actions">
                        <button type="button" className="btn-secondary" onClick={close}>Cancel</button>
                        <button type="submit" className="btn-primary" disabled={!url.trim()}>Import</button>
                    </div>
                </form>
            )}

            {phase.kind === 'embeds' && (
                <div className="kb-import">
                    <p className="modal-subtitle">
                        <strong>{phase.title}</strong>
                        <br />
                        This page has {phase.videos.length === 1 ? 'a YouTube video' : `${phase.videos.length} YouTube videos`}.
                        If the article goes with {phase.videos.length === 1 ? 'it' : 'one of them'}, importing the video
                        instead links each fact to the moment it’s said.
                    </p>
                    <div className="kb-picker-list">
                        {phase.videos.slice(0, EMBEDS_SHOWN).map((id) => (
                            <div key={id} className="kb-picker-row">
                                <span className="kb-picker-thumb">
                                    <img src={`https://i.ytimg.com/vi/${id}/mqdefault.jpg`} alt="" loading="lazy" />
                                </span>
                                <span className="kb-picker-text">
                                    <EmbedTitle id={id} />
                                </span>
                                <button className="btn-secondary kb-small" onClick={() => importEmbedded(phase.sourceId, id)}>
                                    Import this video
                                </button>
                            </div>
                        ))}
                    </div>
                    <div className="modal-actions">
                        <button
                            className="btn-secondary"
                            onClick={() => {
                                api.kbDiscardSource(phase.sourceId);
                                close();
                            }}
                        >
                            Cancel
                        </button>
                        <button className="btn-primary" onClick={() => extract(phase.sourceId)}>Import the article</button>
                    </div>
                </div>
            )}

            {phase.kind === 'pick' && (
                <VideoPicker
                    list={phase.list}
                    onCancel={() => setPhase({ kind: 'url' })}
                    onQueue={queueVideos}
                />
            )}

            {phase.kind === 'queued' && (
                <div className="kb-import">
                    <p className="modal-subtitle">
                        {phase.added
                            ? `Added ${phase.added} video${phase.added === 1 ? '' : 's'} to the import queue.`
                            : 'Nothing was added.'}
                        {phase.skipped > 0 && ` ${phase.skipped} ${phase.skipped === 1 ? 'was' : 'were'} already imported or queued.`}
                    </p>
                    <p className="modal-subtitle">
                        They’re read one at a time in the background, about a minute or two each, and the queue carries on
                        if Bass Hub is closed and opened again. You can close this. When they’re read, review their topics
                        from the Knowledge Base page.
                    </p>
                    <div className="modal-actions">
                        <button className="btn-secondary" onClick={() => { setUrl(''); setPhase({ kind: 'url' }); }}>
                            Import more
                        </button>
                        <button className="btn-primary" onClick={close}>Done</button>
                    </div>
                </div>
            )}

            {phase.kind === 'busy' && (
                <div className="kb-import">
                    <div className="kb-progress" role="status">
                        <span className="kb-spinner" />
                        <span>{phase.label}… {elapsed((now - phase.started) / 1000)}</span>
                    </div>
                    <p className="modal-subtitle">{phase.note}</p>
                    <div className="modal-actions">
                        <button className="btn-secondary" onClick={() => api.kbCancel()}>Cancel</button>
                    </div>
                </div>
            )}

            {phase.kind === 'confirm' && (
                <div className="kb-import">
                    <p className="modal-subtitle">
                        <strong>{phase.extraction.title}</strong>
                        <br />
                        {phase.extraction.pointCount} facts found
                        {phase.extraction.pointCount !== phase.extraction.verifiedCount &&
                            `, ${phase.extraction.pointCount - phase.extraction.verifiedCount} without a matching quote`}
                        {usageLine(phase.extraction.usage) && ` · ${usageLine(phase.extraction.usage)}`}
                    </p>
                    <h4 className="kb-import-heading">File it under</h4>
                    <TopicRows
                        rows={phase.rows}
                        extra={phase.extra}
                        onRow={updateRow}
                        onExtra={(extra) => setPhase({ ...phase, extra })}
                        offerRewrite
                    />
                    <div className="modal-actions">
                        <button className="btn-secondary" onClick={close}>Decide later</button>
                        <button
                            className="btn-primary"
                            disabled={!phase.rows.some((r) => r.checked && r.name.trim()) && !phase.extra.trim()}
                            onClick={() => file(phase.extraction, phase.rows, phase.extra)}
                        >
                            Save and write
                        </button>
                    </div>
                </div>
            )}

            {phase.kind === 'done' && (
                <div className="kb-import">
                    <ul className="kb-done-list">
                        {phase.written.map((w) => (
                            <li key={w.id}>
                                <button className="kb-link-btn" onClick={() => onOpenTopic(w.id)}>{w.name}</button>
                                <span className="kb-topic-row-meta"> written · {usageLine(w.usage)}</span>
                                {w.note && <div className="kb-topic-row-meta">{w.note}</div>}
                            </li>
                        ))}
                        {phase.filed.map((f) => (
                            <li key={f.id}>
                                <button className="kb-link-btn" onClick={() => onOpenTopic(f.id)}>{f.name}</button>
                                <span className="kb-topic-row-meta"> added as a new source. Press Update on the topic to rewrite it.</span>
                            </li>
                        ))}
                    </ul>
                    <p className="kb-meta">
                        Reading: {usageLine(phase.extractUsage) ?? 'reused an earlier reading'}
                        <br />
                        Total cost: {totalCost([phase.extractUsage, ...phase.written.map((w) => w.usage)])}
                    </p>
                    <div className="modal-actions">
                        <button className="btn-secondary" onClick={() => { setUrl(''); setPhase({ kind: 'url' }); }}>
                            Import another
                        </button>
                        <button className="btn-primary" onClick={close}>Done</button>
                    </div>
                </div>
            )}

            {phase.kind === 'error' && (
                <div className="kb-import">
                    <div className="kb-message failed" role="alert">{phase.message}</div>
                    <div className="modal-actions">
                        {phase.actions.map((a, i) => (
                            <button key={a.label} className={i === 0 ? 'btn-primary' : 'btn-secondary'} onClick={a.run}>
                                {a.label}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </Modal>
    );
};

/** A video's title from YouTube's oEmbed endpoint, which needs no key. */
const EmbedTitle = ({ id }: { id: string }) => {
    const [title, setTitle] = useState<string | null>(null);
    useEffect(() => {
        let current = true;
        fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => current && setTitle(data?.title ?? null))
            .catch(() => {});
        return () => {
            current = false;
        };
    }, [id]);
    return <span className="kb-picker-title">{title ?? 'YouTube video'}</span>;
};

export default ImportDialog;
