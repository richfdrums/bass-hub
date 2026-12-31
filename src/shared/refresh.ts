// "The data changed under you": a sync merge brought changes from the other
// device. Screens that show lists call useDataRefresh with their loader and
// reload in place. While any form is open nothing reloads (the editing guard);
// the refresh runs when the last form closes.

import { useEffect, useRef } from 'react';
import { isEditing, onEditingChange } from './editing';

let pending = false;
const listeners = new Set<() => void>();

function flush() {
  if (!pending || isEditing()) return;
  pending = false;
  listeners.forEach((listener) => listener());
}

onEditingChange(flush);

/** Called by the shell when a merge changed something. */
export function announceDataChanged(): void {
  pending = true;
  flush();
}

/** Runs `load` whenever synced data changed, never while a form is open. */
export function useDataRefresh(load: () => void): void {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const listener = () => latest.current();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
