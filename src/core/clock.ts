// The one place the app asks what time it is for row timestamps, so a test can
// move time forward by hand. Sync compares these strings, newest wins.

let now: () => Date = () => new Date();

/** ISO time with milliseconds, e.g. 2026-12-31T16:00:00.123Z. Sorts as text. */
export const nowIso = (): string => now().toISOString();

/** Tests only. Call with no argument to go back to the real clock. */
export function setClock(next?: () => Date): void {
  now = next ?? (() => new Date());
}
