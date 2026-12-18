// Turns any failure in an import step into a result the page can act on.

import { AiError } from '../../core/ai/client';
import type { KbErrorCode, KbResult } from '../../shared/kb';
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
  if (err instanceof AiError) {
    let code: KbErrorCode = 'failed';
    if (/^No .* API key is saved/.test(err.message)) code = 'no-key';
    else if (/^No model is chosen/.test(err.message)) code = 'no-model';
    return { ok: false, code, message: err.message };
  }
  console.error('Knowledge base step failed:', err);
  return { ok: false, code: 'failed', message: `Something went wrong: ${err instanceof Error ? err.message : String(err)}` };
}
