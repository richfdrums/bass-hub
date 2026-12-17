// Captions as stored in kb_sources.content, and checks of a point's quote
// against them. Ported from the Phase 0 script (scripts/kb-spike/run.mjs).

/** One caption word and the second it is spoken. */
export type CaptionWord = [start: number, text: string];

export interface TranscriptLine {
  start: number;
  text: string;
}

/** Flattens YouTube's json3 captions to words, each with its time in seconds. */
export function captionWords(json3: { events?: { tStartMs?: number; segs?: { utf8?: string; tOffsetMs?: number }[] }[] }): CaptionWord[] {
  const words: CaptionWord[] = [];
  for (const event of json3.events ?? []) {
    for (const seg of event.segs ?? []) {
      const start = Math.round(((event.tStartMs ?? 0) + (seg.tOffsetMs ?? 0)) / 10) / 100;
      for (const text of (seg.utf8 ?? '').split(/\s+/)) if (text) words.push([start, text]);
    }
  }
  return words;
}

/** Groups words into lines of about 10 seconds, which is cheaper to send than one per caption. */
export function transcriptLines(words: CaptionWord[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const [start, text] of words) {
    const line = lines.at(-1);
    if (line && start - line.start < 10) line.text += ` ${text}`;
    else lines.push({ start: Math.floor(start), text });
  }
  return lines;
}

export const normalize = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when a quote said to come from the description really is in it. */
export function inDescription(quote: string, description: string): boolean {
  const needle = normalize(quote);
  return needle.length >= 12 && normalize(description).includes(needle);
}

/**
 * Finds a quote in the captions and returns the second it is really spoken,
 * or null. With several matches, the one closest to the model's guess wins.
 */
export function locateQuote(quote: string, words: CaptionWord[], guess: number): number | null {
  const needle = quote.split(/\s+/).map(normalize).filter(Boolean);
  if (needle.length < 4) return null;
  const hay = words.map(([start, text]) => ({ key: normalize(text), start })).filter((w) => w.key);
  let best: number | null = null;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (!needle.every((key, j) => hay[i + j].key === key)) continue;
    if (best === null || Math.abs(hay[i].start - guess) < Math.abs(best - guess)) best = hay[i].start;
  }
  return best === null ? null : Math.floor(best);
}

/** 359 → "5:59", 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
