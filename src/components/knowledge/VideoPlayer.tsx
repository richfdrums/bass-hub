import React, { useEffect, useRef, useState } from 'react';
import { clock } from '../../core/kb/captions';

export interface PlayRequest {
    videoId: string;
    start: number;
    title: string;
    /** Changes on every click, so clicking the same citation twice seeks again. */
    nonce: number;
}

interface Props {
    request: PlayRequest;
    onClose: () => void;
}

const embedUrl = (videoId: string, start: number) =>
    `https://www.youtube.com/embed/${videoId}?start=${start}&autoplay=1&enablejsapi=1&playsinline=1&rel=0`;

/**
 * The YouTube player docked above an article. Another moment in the same
 * video seeks the loaded player; another video loads in its place. The Mac's
 * main process adds the referrer YouTube needs (see allowYouTubeEmbeds).
 */
const VideoPlayer = ({ request, onClose }: Props) => {
    const frame = useRef<HTMLIFrameElement>(null);
    const [src, setSrc] = useState(() => embedUrl(request.videoId, request.start));
    const loaded = useRef(request.videoId);

    useEffect(() => {
        if (loaded.current !== request.videoId) {
            loaded.current = request.videoId;
            setSrc(embedUrl(request.videoId, request.start));
            return;
        }
        const post = (message: object) => frame.current?.contentWindow?.postMessage(JSON.stringify(message), '*');
        const send = (func: string, args: unknown[] = []) => post({ event: 'command', func, args });
        // The player takes commands once a page has said it is listening.
        post({ event: 'listening', id: 1, channel: 'widget' });
        send('seekTo', [request.start, true]);
        send('playVideo');
    }, [request.videoId, request.start, request.nonce]);

    return (
        <div className="kb-player">
            <div className="kb-player-bar">
                <span className="kb-player-title" title={request.title}>
                    {request.title}
                </span>
                <a
                    className="kb-player-link"
                    href={`https://www.youtube.com/watch?v=${request.videoId}&t=${request.start}s`}
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    Open on YouTube at {clock(request.start)}
                </a>
                <button className="kb-icon-btn" onClick={onClose} aria-label="Close player" title="Close player">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                </button>
            </div>
            <div className="kb-player-frame">
                <iframe
                    ref={frame}
                    src={src}
                    title={request.title}
                    allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                    allowFullScreen
                />
            </div>
        </div>
    );
};

export default VideoPlayer;
