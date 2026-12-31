// Which screens have a form open. A `bass-hub://` link must not navigate away
// from unsaved edits, so each form says when it is open and App checks before
// moving. A count rather than a flag, because two guards can overlap.

import { useEffect, useSyncExternalStore } from 'react';

let open = 0;
const listeners = new Set<() => void>();

function change(by: number) {
  open += by;
  listeners.forEach((listener) => listener());
}

/** Call from a screen with whether one of its forms is open right now. */
export function useEditingGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    change(1);
    return () => change(-1);
  }, [active]);
}

export function isEditing(): boolean {
  return open > 0;
}

/** Calls back whenever a form opens or closes. Returns the unsubscribe function. */
export function onEditingChange(listener: () => void): () => void {
  return subscribe(listener);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True while any form is open; re-renders when that changes. */
export function useIsEditing(): boolean {
  return useSyncExternalStore(subscribe, isEditing);
}
