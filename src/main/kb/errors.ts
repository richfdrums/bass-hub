// Turns any failure in an import step into a result the page can act on.

import type { KbResult } from '../../shared/kb';
import { aiFailure } from '../../core/ask/ask';
import { ArticleError } from '../../core/kb/article';
import { FetchError } from './youtube';
import { YtdlpError } from './ytdlp';

export function failure(err: unknown): KbResult<never> {
  if (err instanceof FetchError) {
    const sourceId = (err as FetchError & { sourceId?: number }).sourceId;
    return sourceId ? { ok: false, code: err.code, message: err.message, sourceId } : { ok: false, code: err.code, message: err.message };
  }
  if (err instanceof ArticleError) return { ok: false, code: err.code, message: err.message };
  if (err instanceof YtdlpError) return { ok: false, code: 'ytdlp', message: err.message };
  return aiFailure(err);
}
