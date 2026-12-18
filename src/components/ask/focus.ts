// What Ask AI focuses on when it's opened: the screen, or the trip or topic
// open on it. Screens that show one item report it here while it's open.

import { useEffect } from 'react';
import type { AskFocus } from '../../shared/ask';

let detail: AskFocus | null = null;
const listeners = new Set<() => void>();

function setDetail(next: AskFocus | null) {
    detail = next;
    for (const listener of listeners) listener();
}

/** Calls back whenever the trip or topic on screen changes. Returns the unsubscribe. */
export function onDetailFocusChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Reports the trip or topic on screen, until the component unmounts or `focus` changes. */
export function useDetailFocus(focus: AskFocus | null): void {
    const key = focus ? JSON.stringify(focus) : null;
    useEffect(() => {
        if (!focus) return;
        setDetail(focus);
        return () => {
            if (detail && JSON.stringify(detail) === key) setDetail(null);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
}

/** The focus for a new chat opened on this tab. */
export function focusFor(tab: string): AskFocus {
    if (tab === 'gear') return { kind: 'gear' };
    if (tab === 'trips') return detail?.kind === 'trip' ? detail : { kind: 'trips' };
    if (tab === 'knowledge') return detail?.kind === 'topic' ? detail : { kind: 'library' };
    return { kind: 'everything' };
}

export function focusLabel(focus: AskFocus): string {
    switch (focus.kind) {
        case 'gear':
            return 'Your gear';
        case 'trips':
            return 'Your trips';
        case 'trip':
            return focus.label;
        case 'library':
            return 'Knowledge Base';
        case 'topic':
            return focus.label;
        default:
            return 'Everything';
    }
}
