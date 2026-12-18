import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clock } from '../../core/kb/captions';
import type { KbNativePlayerApi, KbPlayerFrame } from '../../shared/kb';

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

/** The iPad's native player, if this app has one. */
const nativePlayer = (): KbNativePlayerApi | null =>
    typeof window.fishingApi.kbPlayerPlay === 'function' ? (window.fishingApi as KbNativePlayerApi) : null;

/**
 * The YouTube player docked above an article. Another moment in the same
 * video seeks the loaded player; another video loads in its place.
 *
 * On the Mac it is an iframe in a dock that sticks to the top as the article
 * scrolls; the main process adds the referrer YouTube needs (see
 * allowYouTubeEmbeds). On the iPad YouTube refuses the app's page, so the
 * video plays in a native view laid over the dock's video area. A native
 * view can't follow a scrolling page smoothly, so there the dock stays fixed
 * at the top of the content area and the page scrolls beneath it.
 */
const VideoPlayer = (props: Props) => {
    const native = nativePlayer();
    return native ? <NativeDock {...props} native={native} /> : <IframeDock {...props} />;
};

const IframeDock = ({ request, onClose }: Props) => {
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
        <div className="kb-player-dock">
            <div className="kb-player">
                <PlayerBar request={request} onClose={onClose} />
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
        </div>
    );
};

const NativeDock = ({ request, onClose, native }: Props & { native: KbNativePlayerApi }) => {
    const dock = useRef<HTMLDivElement>(null);
    const area = useRef<HTMLDivElement>(null);
    const [host] = useState(() => document.querySelector<HTMLElement>('.main-content'));

    /** The video area on screen; hidden while the expanded sidebar covers it. */
    const frame = (): KbPlayerFrame | null => {
        const box = area.current?.getBoundingClientRect();
        if (!box) return null;
        const hidden = document.querySelector('.sidebar.expanded') !== null;
        return { x: box.left, y: box.top, width: box.width, height: box.height, hidden };
    };

    // Pad the page so it starts below the dock, keeping what's on screen in
    // place if the article was already scrolled.
    useLayoutEffect(() => {
        const scroller = host?.querySelector<HTMLElement>('.scroll-area');
        const box = dock.current;
        if (!host || !scroller || !box) return;
        host.classList.add('kb-docked');
        let height = 0;
        const fit = () => {
            const next = box.offsetHeight;
            if (next === height) return;
            if (scroller.scrollTop > 0) scroller.scrollTop += next - height;
            height = next;
            host.style.setProperty('--kb-dock-height', `${next}px`);
        };
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(box);
        return () => {
            observer.disconnect();
            host.classList.remove('kb-docked');
            host.style.removeProperty('--kb-dock-height');
            if (scroller.scrollTop > 0) scroller.scrollTop -= height;
        };
    }, [host]);

    // Keep the native view on the video area, and remove it with the dock.
    useEffect(() => {
        let sent = '';
        const place = () => {
            const f = frame();
            const key = JSON.stringify(f);
            if (!f || key === sent) return;
            sent = key;
            void native.kbPlayerPlace(f);
        };
        // The sidebar and a rotation animate, moving the area without
        // resizing it, so follow it for a moment after either starts.
        let raf = 0;
        const follow = () => {
            const until = performance.now() + 700;
            cancelAnimationFrame(raf);
            const step = () => {
                place();
                if (performance.now() < until) raf = requestAnimationFrame(step);
            };
            raf = requestAnimationFrame(step);
        };
        const resize = new ResizeObserver(follow);
        if (area.current) resize.observe(area.current);
        const sidebar = document.querySelector('.sidebar');
        const toggled = new MutationObserver(follow);
        if (sidebar) toggled.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
        window.addEventListener('resize', follow);
        return () => {
            cancelAnimationFrame(raf);
            resize.disconnect();
            toggled.disconnect();
            window.removeEventListener('resize', follow);
            void native.kbPlayerClose();
        };
    }, [native]);

    useEffect(() => {
        const f = frame();
        if (f) void native.kbPlayerPlay({ videoId: request.videoId, start: request.start, ...f });
    }, [native, request.videoId, request.start, request.nonce]);

    const content = (
        <div className="kb-player-dock floating" ref={dock}>
            <div className="kb-player">
                <PlayerBar request={request} onClose={onClose} />
                <div className="kb-player-frame" ref={area} />
            </div>
        </div>
    );
    return host ? createPortal(content, host) : content;
};

const PlayerBar = ({ request, onClose }: Props) => (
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
);

export default VideoPlayer;
