import React, { useCallback, useEffect, useState } from 'react';
import type { KbInboxVideo, KbPlaylist } from '../../shared/kb';
import Modal from '../Modal.jsx';
import VideoPicker from './VideoPicker';
import { importApi } from './format';

interface Props {
    onClose: () => void;
}

/** New videos from the watched playlist: approve them into the import queue, or dismiss them. */
const InboxDialog = ({ onClose }: Props) => {
    const api = importApi()!;
    const [videos, setVideos] = useState<KbInboxVideo[] | null>(null);
    const [playlist, setPlaylist] = useState<KbPlaylist | null>(null);
    const [message, setMessage] = useState<string | null>(null);

    const load = useCallback(async () => {
        const [list, watched] = await Promise.all([api.kbInbox(), api.kbPlaylist()]);
        setVideos(list);
        setPlaylist(watched);
        return list;
    }, [api]);

    useEffect(() => {
        load();
    }, [load]);

    const after = async (text: string) => {
        const left = await load();
        if (left.length) setMessage(text);
        else onClose();
    };

    return (
        <Modal isOpen onClose={onClose} title="Inbox" size="large">
            {videos === null ? null : (
                <>
                    {message && (
                        <p className="ai-status ok" role="status">
                            {message}
                        </p>
                    )}
                    <VideoPicker
                        key={videos.map((v) => v.youtubeId).join()}
                        list={{
                            title: playlist?.title ?? 'Your playlist',
                            videos: videos.map((v) => ({ ...v, views: null, state: null })),
                            capped: false,
                        }}
                        backLabel="Close"
                        onCancel={onClose}
                        onQueue={async (chosen) => {
                            const { added } = await api.kbInboxApprove(chosen.map((v) => v.youtubeId));
                            after(`Added ${added} to the import queue.`);
                        }}
                        onDismiss={async (ids) => {
                            await api.kbInboxDismiss(ids);
                            after(`Dismissed ${ids.length}. They won’t come back from the playlist.`);
                        }}
                    />
                </>
            )}
        </Modal>
    );
};

export default InboxDialog;
