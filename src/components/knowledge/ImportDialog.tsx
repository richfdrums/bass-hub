import React, { useEffect, useState } from 'react';
import Modal from '../Modal.jsx';
import type { KbErrorCode, KbExtraction, KbUsage } from '../../shared/kb';
import { dollars, elapsed, importApi, usageLine } from './format';

interface Props {
    onClose: () => void;
    onOpenTopic: (id: number) => void;
    onOpenSettings: () => void;
    /** Called whenever the library changed, so the list can reload. */
    onChanged: () => void;
}

interface Row {
    key: string;
    checked: boolean;
    name: string;
    aliases: string[];
    existingTopicId: number | null;
    /** The existing topic already has an article, so it is only updated if asked. */
    hasArticle: boolean;
    rewrite: boolean;
}

interface Written {
    id: number;
    name: string;
    usage: KbUsage | null;
    note?: string;
}

type Phase =
    | { kind: 'url' }
    | { kind: 'busy'; label: string; started: number }
    | { kind: 'confirm'; extraction: KbExtraction; rows: Row[]; extra: string }
    | { kind: 'done'; extractUsage: KbUsage | null; written: Written[]; filed: { id: number; name: string }[] }
    | { kind: 'error'; message: string; code: KbErrorCode; actions: { label: string; run: () => void }[] };

/** The summed cost, or a note when any call's cost wasn't reported. */
function totalCost(usages: (KbUsage | null)[]): string {
    const known = usages.filter((u): u is KbUsage => Boolean(u));
    if (known.some((u) => u.cost === null)) return 'not reported by the provider';
    return dollars(known.reduce((sum, u) => sum + (u.cost ?? 0), 0)) ?? '';
}

const ImportDialog = ({ onClose, onOpenTopic, onOpenSettings, onChanged }: Props) => {
    const api = importApi()!;
    const [url, setUrl] = useState('');
    const [phase, setPhase] = useState<Phase>({ kind: 'url' });
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        if (phase.kind !== 'busy') return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [phase.kind]);

    const busy = (label: string) => {
        setNow(Date.now());
        setPhase({ kind: 'busy', label, started: Date.now() });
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
        if (retry && ['failed', 'ytdlp'].includes(code)) actions.push({ label: 'Try again', run: retry });
        actions.push({ label: 'Back', run: () => setPhase({ kind: 'url' }) });
        setPhase({ kind: 'error', code, message, actions });
    };

    const start = async () => {
        const status = await api.kbYtdlpStatus();
        busy(status.installed ? 'Fetching the video’s captions' : 'Installing yt-dlp and fetching the captions');
        const fetched = await api.kbFetchVideo(url);
        if (!fetched.ok) return fail(fetched.code, fetched.message, start, fetched.sourceId);
        onChanged();
        if (fetched.value.status === 'extracted') {
            const saved = await api.kbGetExtraction(fetched.value.sourceId);
            if (saved.ok) return confirm(saved.value);
        }
        await extract(fetched.value.sourceId);
    };

    const extract = async (sourceId: number) => {
        busy('Reading the video and pulling out the facts');
        const result = await api.kbExtract(sourceId);
        if (!result.ok) return fail(result.code, result.message, () => extract(sourceId));
        await confirm(result.value);
    };

    const confirm = async (extraction: KbExtraction) => {
        const topics = await window.fishingApi.kbListTopics();
        const withArticle = new Set(topics.filter((t) => t.hasArticle).map((t) => t.id));
        const rows = extraction.suggestions.map((s, i): Row => ({
            key: `s${i}`,
            checked: i === 0 || s.existingTopicId !== null,
            name: s.name,
            aliases: s.aliases,
            existingTopicId: s.existingTopicId,
            hasArticle: s.existingTopicId !== null && withArticle.has(s.existingTopicId),
            rewrite: false,
        }));
        setPhase({ kind: 'confirm', extraction, rows, extra: '' });
    };

    const file = async (extraction: KbExtraction, rows: Row[], extra: string) => {
        const chosen = rows.filter((r) => r.checked && r.name.trim());
        if (extra.trim()) {
            chosen.push({ key: 'extra', checked: true, name: extra.trim(), aliases: [], existingTopicId: null, hasArticle: false, rewrite: false });
        }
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
        <Modal isOpen onClose={phase.kind === 'busy' ? () => {} : close} title="Import a YouTube video" size="large">
            {phase.kind === 'url' && (
                <form
                    className="kb-import"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (url.trim()) start();
                    }}
                >
                    <p className="modal-subtitle">
                        Paste a video link. Bass Hub reads its captions and description, pulls out the facts, and files them
                        under topics you confirm.
                    </p>
                    <input
                        className="settings-input"
                        autoFocus
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder="https://youtu.be/…"
                    />
                    <div className="modal-actions">
                        <button type="button" className="btn-secondary" onClick={close}>Cancel</button>
                        <button type="submit" className="btn-primary" disabled={!url.trim()}>Import</button>
                    </div>
                </form>
            )}

            {phase.kind === 'busy' && (
                <div className="kb-import">
                    <div className="kb-progress" role="status">
                        <span className="kb-spinner" />
                        <span>{phase.label}… {elapsed((now - phase.started) / 1000)}</span>
                    </div>
                    <p className="modal-subtitle">Reading a video usually takes one to two minutes, and so does writing an article.</p>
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
                    <div className="kb-topic-rows">
                        {phase.rows.map((row) => (
                            <div key={row.key} className={`kb-topic-row ${row.checked ? '' : 'off'}`}>
                                <input
                                    type="checkbox"
                                    checked={row.checked}
                                    onChange={(e) => updateRow(row.key, { checked: e.target.checked })}
                                    aria-label={`Use ${row.name}`}
                                />
                                <div className="kb-topic-row-body">
                                    <input
                                        className="settings-input"
                                        value={row.name}
                                        onChange={(e) => updateRow(row.key, { name: e.target.value })}
                                        disabled={!row.checked}
                                    />
                                    <div className="kb-topic-row-meta">
                                        {row.existingTopicId !== null ? 'Adds to your existing topic' : 'New topic'}
                                        {row.aliases.length > 0 && ` · also called ${row.aliases.join(', ')}`}
                                    </div>
                                    {row.checked && row.hasArticle && (
                                        <label className="kb-topic-row-meta kb-check">
                                            <input
                                                type="checkbox"
                                                checked={row.rewrite}
                                                onChange={(e) => updateRow(row.key, { rewrite: e.target.checked })}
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
                                value={phase.extra}
                                placeholder="Another topic"
                                onChange={(e) => setPhase({ ...phase, extra: e.target.value })}
                            />
                        </div>
                    </div>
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

export default ImportDialog;
