import React, { useEffect, useState } from 'react';
import type { KbPlaylist } from '../../shared/kb';
import { importApi } from './format';

const when = (iso: string | null) =>
    iso
        ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : 'not yet';

/**
 * The unlisted YouTube playlist Bass Hub watches. New videos in it go to the
 * Knowledge Base inbox. A card inside YtdlpSettings' section; Mac only.
 */
const PlaylistSettings = () => {
    const api = importApi();
    const [playlist, setPlaylist] = useState<KbPlaylist | null | undefined>(undefined);
    const [link, setLink] = useState('');
    const [busy, setBusy] = useState<'save' | 'check' | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!api) return;
        const load = () => api.kbPlaylist().then(setPlaylist).catch((err) => console.error('Playlist failed:', err));
        load();
        // A check in the background updates the time and any error.
        return api.kbOnQueueChange(load);
    }, []);

    if (!api || playlist === undefined) return null;

    const save = async () => {
        setBusy('save');
        setError(null);
        const result = await api.kbSetPlaylist(link);
        setBusy(null);
        if (result.ok) {
            setPlaylist(result.value);
            setLink('');
        } else {
            setError(result.message);
        }
    };

    const check = async () => {
        setBusy('check');
        setError(null);
        const result = await api.kbCheckPlaylist();
        setBusy(null);
        if (result.ok) setPlaylist(result.value);
        else setError(result.message);
    };

    const remove = async () => {
        if (!window.confirm('Stop watching this playlist? Videos waiting in the inbox are removed from it; nothing in your library changes.')) return;
        await api.kbRemovePlaylist();
        setPlaylist(null);
        setError(null);
    };

    return (
        <div className="action-card full-width">
            <h3>Playlist to watch</h3>
            <p>
                Add videos to an unlisted YouTube playlist as you watch, and they show up in the Knowledge Base inbox. Nothing
                is read until you approve it there. Bass Hub checks when it starts and every hour.
            </p>
            {playlist ? (
                <>
                    <div className="ai-controls">
                        <span className="settings-hint">
                            <strong>{playlist.title}</strong> · {playlist.videoCount} video{playlist.videoCount === 1 ? '' : 's'} ·
                            checked {when(playlist.checkedAt)}
                        </span>
                        <button className="btn-secondary" onClick={check} disabled={busy !== null}>
                            {busy === 'check' ? 'Checking…' : 'Check now'}
                        </button>
                        <button className="btn-secondary" onClick={remove} disabled={busy !== null}>
                            Remove
                        </button>
                    </div>
                    {playlist.error && !error && (
                        <p role="alert" className="ai-status failed">
                            {playlist.error}
                        </p>
                    )}
                </>
            ) : (
                <form
                    className="ai-controls"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <input
                        className="settings-input"
                        type="url"
                        value={link}
                        onChange={(event) => setLink(event.target.value)}
                        placeholder="https://www.youtube.com/playlist?list=…"
                        aria-label="Playlist link"
                    />
                    <button type="submit" className="btn-secondary" disabled={!link.trim() || busy !== null}>
                        {busy === 'save' ? 'Reading…' : 'Watch'}
                    </button>
                </form>
            )}
            {error && (
                <p role="alert" className="ai-status failed">
                    {error}
                </p>
            )}
        </div>
    );
};

export default PlaylistSettings;
