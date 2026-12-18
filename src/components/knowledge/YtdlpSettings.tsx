import React, { useEffect, useState } from 'react';
import type { KbYtdlpStatus } from '../../shared/kb';
import { importApi } from './format';
import PlaylistSettings from './PlaylistSettings';

/** Settings card for the YouTube reader. Mac only, like importing. */
const YtdlpSettings = () => {
    const api = importApi();
    const [status, setStatus] = useState<KbYtdlpStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

    useEffect(() => {
        api?.kbYtdlpStatus().then(setStatus).catch((err) => console.error('yt-dlp status failed:', err));
    }, []);

    if (!api) return null;

    const install = async () => {
        setBusy(true);
        setResult(null);
        const before = status?.version;
        const outcome = await api.kbYtdlpInstall();
        setBusy(false);
        if (outcome.ok) {
            setStatus(outcome.value);
            setResult({
                ok: true,
                message: before && before === outcome.value.version ? 'Already the latest version.' : `Installed version ${outcome.value.version}.`,
            });
        } else {
            setResult({ ok: false, message: outcome.message });
        }
    };

    return (
        <section className="settings-section">
            <div className="section-header">
                <div className="section-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M4 19.5A2.5 2.5 0 016.5 17H20M4 19.5A2.5 2.5 0 006.5 22H20V2H6.5A2.5 2.5 0 004 4.5v15z" />
                    </svg>
                </div>
                <div className="section-info">
                    <h2>Knowledge Base</h2>
                    <p>How Bass Hub reads YouTube videos, and the playlist it watches for new ones.</p>
                </div>
            </div>
            <div className="settings-actions">
                <div className="action-card full-width">
                    <h3>YouTube reader (yt-dlp)</h3>
                    <p>
                        Fetches a video’s captions and description; no video is downloaded. It installs itself on the first
                        import. When YouTube changes and imports start failing, update it here.
                    </p>
                    <div className="ai-controls">
                        <span className="settings-hint">
                            {status === null ? 'Checking…' : status.installed ? `Version ${status.version}` : 'Not installed yet'}
                        </span>
                        <button className="btn-secondary" onClick={install} disabled={busy || status === null}>
                            {busy ? 'Downloading…' : status?.installed ? 'Update yt-dlp' : 'Install yt-dlp'}
                        </button>
                    </div>
                    {result && (
                        <p role="status" className={`ai-status ${result.ok ? 'ok' : 'failed'}`}>
                            {result.message}
                        </p>
                    )}
                </div>
                <PlaylistSettings />
            </div>
        </section>
    );
};

export default YtdlpSettings;
