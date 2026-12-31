// `bass-hub://` links, shared by both shells.
//
// Any web page can open one of these, so parsing is strict: one action
// (`add`), one parameter (`url`), and only http/https addresses come through.
// Everything else returns null and is ignored. A link only ever opens the gear
// form; it never saves anything.

export const LINK_SCHEME = 'bass-hub';

const MAX_URL_LENGTH = 4096;

/** `bass-hub://add?url=<encoded>` → the product URL, or null if not acceptable. */
export function parseDeepLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH + 64) return null;

  let link: URL;
  try {
    link = new URL(raw.trim());
  } catch {
    return null;
  }
  if (link.protocol !== `${LINK_SCHEME}:`) return null;
  if (link.hostname !== 'add' || (link.pathname !== '' && link.pathname !== '/')) return null;
  if (link.username || link.password || link.port) return null;

  const values = link.searchParams.getAll('url');
  if (values.length !== 1) return null;
  return acceptProductUrl(values[0]);
}

/** Only a plain web address with a host is accepted. */
function acceptProductUrl(value: string): string | null {
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_URL_LENGTH) return null;

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return url.href;
}

// Parameters that say where a visitor came from, not which product it is.
// Anything not listed stays, because it may identify the product (?pid=…).
const TRACKING_PARAMS = new Set([
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'yclid', 'twclid',
  'ttclid', 'igshid', 'srsltid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'ref', 'ref_', 'referrer',
  'source', 'cmpid', 'irclickid', 'clickid', 'sscid', 'epik', 'li_fat_id',
]);

function isTrackingParam(name: string): boolean {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || key.startsWith('mkt_') || TRACKING_PARAMS.has(key);
}

/**
 * A comparison key for a product address. Ignores the scheme, `www.`, case in
 * the host, a trailing slash, the fragment and tracking parameters; keeps the
 * rest of the query (in a fixed order). Returns '' for something that isn't an address.
 */
export function normalizeProductUrl(value: string | null | undefined): string {
  if (!value) return '';
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
  } catch {
    return '';
  }
  if (!url.hostname) return '';

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '');
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParam(name))
    .map(([name, v]) => `${name}=${v}`)
    .sort();
  return `${host}${path}${params.length ? `?${params.join('&')}` : ''}`;
}

/** The gear item whose saved URL is the same product page, if any. */
export function findGearByUrl<T extends { url?: string | null }>(gear: T[], url: string): T | undefined {
  const wanted = normalizeProductUrl(url);
  if (!wanted) return undefined;
  return gear.find((item) => normalizeProductUrl(item.url) === wanted);
}
