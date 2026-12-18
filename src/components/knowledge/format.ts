import type { KbUsage } from '../../shared/kb';
import type { KnowledgeImportApi } from '../../shared/kb';

/** The import half of the API exists only on the Mac. */
export const importApi = (): (typeof window.fishingApi & KnowledgeImportApi) | null =>
    typeof window.fishingApi.kbFetchVideo === 'function'
        ? (window.fishingApi as typeof window.fishingApi & KnowledgeImportApi)
        : null;

const count = new Intl.NumberFormat();

/** "deepseek/deepseek-v4.1-flash" → "deepseek-v4.1-flash". */
export const modelName = (model: string | null | undefined): string => (model ? model.split('/').pop()! : 'unknown model');

/** "$0.012", or "under $0.001". Null when unknown. */
export function dollars(cost: number | null): string | null {
    if (cost === null) return null;
    if (cost < 0.001) return 'under $0.001';
    return `$${cost < 0.1 ? cost.toFixed(3) : cost.toFixed(2)}`;
}

/** "deepseek-v4.1-flash · 12,345 in, 6,789 out · $0.012". */
export function usageLine(usage: KbUsage | null): string | null {
    if (!usage) return null;
    const parts = [
        modelName(usage.model),
        `${count.format(usage.inputTokens)} in, ${count.format(usage.outputTokens)} out`,
        dollars(usage.cost),
    ];
    return parts.filter(Boolean).join(' · ');
}

/** SQLite's UTC "2026-12-17 20:43:52" as a local date. */
export function day(timestamp: string | null): string | null {
    if (!timestamp) return null;
    const date = new Date(timestamp.includes('T') ? timestamp : `${timestamp.replace(' ', 'T')}Z`);
    if (Number.isNaN(date.getTime())) return timestamp;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "2024-08-07" as "Aug 7, 2024", leaving the date as written. */
export function published(date: string | null): string | null {
    if (!date) return null;
    const [y, m, d] = date.split('-').map(Number);
    if (!y || !m || !d) return date;
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Seconds as "24 min" or "1 hr 5 min". */
export function length(seconds: number | null): string | null {
    if (!seconds) return null;
    const minutes = Math.round(seconds / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min` : `${minutes} min`;
}

/** Seconds since a step started, as "0:42". */
export const elapsed = (seconds: number): string =>
    `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
