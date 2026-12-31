import React, { useEffect, useState } from 'react';
import type { SyncStatus } from '../shared/sync';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'not yet');

/**
 * The iCloud sync card: on or off, when it last checked, the other device, any
 * problem in plain words, and Sync now. Same card on the Mac and the iPad.
 */
const SyncSettings = () => {
    const api = window.fishingApi;
    const [status, setStatus] = useState<SyncStatus | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        api.getSyncStatus().then((s) => alive && setStatus(s)).catch((err) => console.error('Sync status failed:', err));
        const stop = api.onSyncStatus((s) => alive && setStatus(s));
        return () => {
            alive = false;
            stop();
        };
    }, [api]);

    if (!status) return null;

    const other = status.device === 'mac' ? 'iPad' : 'Mac';
    const act = async (run: () => Promise<SyncStatus>) => {
        setBusy(true);
        try {
            setStatus(await run());
        } catch (err) {
            alert(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setBusy(false);
        }
    };
    const peer = status.peers.find((p) => p.name === other) ?? status.peers[0];

    return (
        <section className="settings-section">
            <div className="section-header">
                <div className="section-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M3 12a9 9 0 0115.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 01-15.5 6.2L3 16M3 21v-5h5" />
                    </svg>
                </div>
                <div className="section-info">
                    <h2>iCloud Sync</h2>
                    <p>
                        Keeps gear, trips, quick links, Ask AI chats and the Knowledge Base the same on your Mac and
                        iPad. Turn it on once on each device.
                    </p>
                </div>
            </div>

            <div className="settings-actions">
                <div className="action-card full-width">
                    <h3>{status.enabled ? 'Sync is on' : 'Sync is off'}</h3>
                    {!status.enabled ? (
                        <>
                            <p>
                                Turning it on saves a backup of this {status.device === 'mac' ? 'Mac' : 'iPad'}'s data
                                first, then merges with the {other} and keeps them in step. Your Google Maps key, AI
                                keys and photos stay on each device.
                            </p>
                            <button className="btn-primary" disabled={busy} onClick={() => act(() => api.setSyncEnabled(true))}>
                                {busy ? 'Turning on...' : 'Turn on iCloud Sync'}
                            </button>
                        </>
                    ) : (
                        <>
                            <p>
                                Last checked: {when(status.lastSynced)}
                                {status.pending ? ' · changes waiting to upload' : ''}
                                <br />
                                {peer
                                    ? `${peer.name}: last saved its changes ${when(peer.writtenAt)}`
                                    : `No ${other} has shared its data yet. Turn sync on there too.`}
                            </p>
                            {status.problem && (
                                <p style={{ color: 'var(--danger)' }} role="alert">
                                    {status.problem}
                                </p>
                            )}
                            <div className="modal-actions">
                                <button
                                    className="btn-primary"
                                    disabled={busy || status.state === 'working'}
                                    onClick={() => act(() => api.syncNow())}
                                >
                                    {busy || status.state === 'working' ? 'Syncing...' : 'Sync now'}
                                </button>
                                <button className="btn-secondary" disabled={busy} onClick={() => act(() => api.setSyncEnabled(false))}>
                                    Turn off
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </section>
    );
};

export default SyncSettings;
