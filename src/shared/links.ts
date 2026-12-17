import { z } from 'zod';
import { pagedQuerySchema, pagedResponseSchema } from './pagination.js';
import { t, type StringKey } from './strings.js';

// The link rules, used by createLink, by the routes and by the admin forms. Every check refuses;
// nothing is rewritten, cut or cleaned except the title and the outer whitespace of the URL.

export const MAX_URL_LENGTH = 2048;
export const MAX_KEYWORD_LENGTH = 100;
export const MAX_TITLE_LENGTH = 1000;
/** A caller's title above this many code points is refused before any cleaning. */
export const MAX_RAW_TITLE_LENGTH = 4000;

/** Words that are never keywords: paths of the application. Compared in lower case. */
export const RESERVED_KEYWORDS = [
  'admin',
  'api',
  'assets',
  'healthz',
  'readyz',
  'livez',
  'metrics',
  'static',
  'robots.txt',
  'favicon.ico',
  'setup',
] as const;

export type RefusalCode =
  | 'url_scheme'
  | 'url_invalid'
  | 'url_too_long'
  | 'short_url_loop'
  | 'keyword_invalid'
  | 'keyword_reserved'
  | 'keyword_taken'
  | 'title_too_long'
  | 'url_taken';

export interface Refusal {
  ok: false;
  code: RefusalCode;
  message: StringKey;
}

export type UrlCheck = { ok: true; url: string; normalized: string; host: string } | Refusal;

const schemePattern = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const httpPattern = /^https?:\/\//i;
// Whitespace, control characters (\p{Cc}), format characters (\p{Cf}: bidirectional controls,
// zero-width characters, soft hyphen, byte-order mark) and a backslash: the parser would change
// them silently, or a reader would see something other than the stored text.
const unsafeUrlCharacter = /[\s\p{Cc}\p{Cf}\\]/u;

function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    count++;
    if ((text.codePointAt(i) ?? 0) > 0xffff) i++;
  }
  return count;
}

function refuse<C extends RefusalCode>(code: C, message: StringKey): Refusal & { code: C } {
  return { ok: false, code, message };
}

/** The host of a parsed URL without one trailing dot; an IPv6 host keeps its brackets. */
function hostWithoutDot(parsed: URL): string {
  const host = parsed.hostname;
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/** Where the part after the authority begins in a URL that starts with `http://` or `https://`. */
function restStart(url: string): number {
  const authorityStart = url.indexOf('//') + 2;
  const end = url.slice(authorityStart).search(/[/?#]/);
  return end === -1 ? url.length : authorityStart + end;
}

/**
 * The normalised form that duplicate detection compares: the parser's scheme and host (one
 * trailing dot removed) and port (the default one dropped), then the rest of the input as given.
 * The input must be a trimmed URL that `checkUrl` accepts.
 */
export function normalizeUrl(trimmedValidUrl: string): string {
  const parsed = new URL(trimmedValidUrl);
  const port = parsed.port === '' ? '' : `:${parsed.port}`;
  const rest = trimmedValidUrl.slice(restStart(trimmedValidUrl));
  return `${parsed.protocol}//${hostWithoutDot(parsed)}${port}${rest === '' ? '/' : rest}`;
}

/**
 * Checks a long URL against every rule except the site's own address. `url` of a success is the
 * trimmed input, stored as it is.
 */
export function checkUrlForm(raw: string): UrlCheck {
  const url = raw.trim();
  if (url === '') return refuse('url_invalid', 'links.urlInvalid');
  // A string of more than 2,048 code units can still be short enough in code points.
  if (url.length > MAX_URL_LENGTH * 2 || codePointCount(url) > MAX_URL_LENGTH) {
    return refuse('url_too_long', 'links.urlTooLong');
  }
  const scheme = schemePattern.exec(url);
  if (scheme === null) return refuse('url_scheme', 'links.urlScheme');
  const name = scheme[0].slice(0, -1).toLowerCase();
  if (name !== 'http' && name !== 'https') return refuse('url_scheme', 'links.urlScheme');
  if (!httpPattern.test(url) || unsafeUrlCharacter.test(url)) {
    return refuse('url_invalid', 'links.urlInvalid');
  }
  const authorityStart = url.indexOf('//') + 2;
  // `https:///path` would be read as `https://path/`: an empty authority is refused, not mended.
  if (restStart(url) === authorityStart) return refuse('url_invalid', 'links.urlInvalid');
  if (url.slice(authorityStart, restStart(url)).includes('@')) {
    return refuse('url_invalid', 'links.urlCredentials');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse('url_invalid', 'links.urlInvalid');
  }
  const host = hostWithoutDot(parsed);
  if (host === '' || parsed.username !== '' || parsed.password !== '') {
    return refuse('url_invalid', 'links.urlInvalid');
  }
  return { ok: true, url, normalized: normalizeUrl(url), host };
}

/**
 * Checks a long URL against the rules and the site's own address (`publicUrl`): a URL on the
 * host name of the site, with any scheme and port, would lead back to the site.
 */
export function checkUrl(raw: string, publicUrl: string): UrlCheck {
  const checked = checkUrlForm(raw);
  if (checked.ok && withoutDots(checked.host) === withoutDots(ownHost(publicUrl))) {
    return refuse('short_url_loop', 'links.shortUrlLoop');
  }
  return checked;
}

/** A host name without any trailing dots, for the comparison with the site's own host. */
function withoutDots(host: string): string {
  return host.replace(/\.+$/, '');
}

/** The host name of `PUBLIC_URL` as the parser writes it, without a trailing dot. */
function ownHost(publicUrl: string): string {
  return hostWithoutDot(new URL(publicUrl));
}

/** True for a reserved word in any case, and for anything that starts with a dot. */
export function isReservedKeyword(keyword: string): boolean {
  if (keyword.startsWith('.')) return true;
  return (RESERVED_KEYWORDS as readonly string[]).includes(keyword.toLowerCase());
}

const keywordPattern = /^[A-Za-z0-9_-]{1,100}$/;

/** Checks a keyword: reserved words first (in any case), then length and characters. */
export function checkKeyword(keyword: string): { ok: true } | Refusal {
  if (isReservedKeyword(keyword)) return refuse('keyword_reserved', 'links.keywordReserved');
  if (!keywordPattern.test(keyword)) return refuse('keyword_invalid', 'links.keywordInvalid');
  return { ok: true };
}

/**
 * Removes tags, turns control characters into spaces, removes format characters (bidirectional
 * controls and zero-width characters included), collapses whitespace and trims. The tag pattern
 * cannot backtrack over a `<`, so the work is linear in the input. May answer an empty string.
 */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/<[^<>]*>/g, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Checks the size of a caller's title before cleaning it, cleans it, and checks the result. */
export function checkTitle(
  raw: string,
): { ok: true; title: string } | (Refusal & { code: 'title_too_long' }) {
  // 4,000 code points are at most 8,000 code units, so a longer string is refused without counting.
  if (raw.length > MAX_RAW_TITLE_LENGTH * 2 || codePointCount(raw) > MAX_RAW_TITLE_LENGTH) {
    return refuse('title_too_long', 'links.titleTooLong');
  }
  const title = cleanTitle(raw);
  if (codePointCount(title) > MAX_TITLE_LENGTH) {
    return refuse('title_too_long', 'links.titleTooLong');
  }
  return { ok: true, title };
}

/** A link as the API answers it. Dates are ISO 8601 UTC strings. */
export const linkSchema = z
  .object({
    id: z.number().int(),
    keyword: z.string(),
    url: z.string(),
    title: z.string().nullable(),
    // Used as an address in the browser: nothing but http or https.
    shortUrl: z.string().regex(/^https?:/i),
    clickCount: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    /** Null once the user is deleted, or for a link of the operator. */
    createdBy: z.object({ id: z.uuid(), username: z.string() }).nullable(),
  })
  .meta({ id: 'Link' });

export type LinkBody = z.infer<typeof linkSchema>;

/** Request body of `POST /links`. The domain's rules check the values, so these are plain strings. */
export const createLinkBodySchema = z.strictObject({
  url: z.string().describe('The long URL, http or https.'),
  keyword: z
    .string()
    .nullable()
    .optional()
    .describe('The short keyword. Absent or null: one is generated.'),
  title: z
    .string()
    .nullable()
    .optional()
    .describe('The title. Absent, null or empty: it is fetched from the page.'),
});

/** Request body of `PATCH /links/{id}`: any subset of the fields. */
export const updateLinkBodySchema = z.strictObject({
  url: z.string().optional(),
  keyword: z.string().optional(),
  title: z.string().nullable().optional().describe('Null or empty clears the title.'),
});

/** Path parameter of the routes of one link: digits to a whole number of 1 or more. */
export const linkParamsSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .transform(Number)
    .describe('The link id.')
    .meta({ type: 'integer', pattern: undefined, minimum: 1 }),
});

/** Query of `GET /links/expand`: exactly one of the two. */
export const expandQuerySchema = z.strictObject({
  shortUrl: z.string().optional().describe('A short URL of this site.'),
  keyword: z.string().optional().describe('A keyword.'),
});

export const LIST_FIELDS = ['all', 'keyword', 'url', 'title'] as const;
export const LIST_SORTS = ['createdAt', 'keyword', 'url', 'title', 'clicks'] as const;
export const LIST_ORDERS = ['asc', 'desc'] as const;
export const CLICK_OPS = ['gt', 'lt'] as const;
export const DATE_OPS = ['before', 'after', 'between'] as const;
export const MAX_SEARCH_LENGTH = 200;
export const MAX_WILDCARDS = 10;

// The values are text because an empty value means "not given"; `parseListQuery` checks them and
// names the field of each refusal. The metadata documents the allowed values.
const optionalText = (description: string, values?: readonly string[]) =>
  z
    .string()
    .max(MAX_SEARCH_LENGTH, { error: t('links.list.searchLength') })
    .optional()
    .describe(description)
    .meta(values === undefined ? {} : { enum: [...values] });

/** The query of `GET /links`, before `parseListQuery` has checked the combinations. */
export const listQuerySchema = pagedQuerySchema.extend({
  // Lengths count UTF-16 code units (the JSON Schema `maxLength` of the document says characters).
  q: z
    .string()
    .max(MAX_SEARCH_LENGTH, { error: t('links.list.searchLength') })
    .optional()
    .describe(
      'Search text, matched anywhere and without regard to case. `*` is a wildcard (at most 10); every other character is literal.',
    ),
  field: optionalText('Where to search. Default all.', LIST_FIELDS),
  clicksOp: optionalText('Click filter: more than (gt) or fewer than (lt) `clicks`.', CLICK_OPS),
  clicks: optionalText('A whole number of 0 or more, with `clicksOp`.'),
  dateOp: optionalText(
    'Date filter on the creation day, in the site time zone, with `dateFrom` and for between `dateTo`.',
    DATE_OPS,
  ),
  dateFrom: optionalText('A day as YYYY-MM-DD.'),
  dateTo: optionalText('The last day as YYYY-MM-DD, for between.'),
  sort: optionalText('Sort column. Default createdAt.', LIST_SORTS),
  order: optionalText(
    'Sort order. Default desc for createdAt and clicks, asc for the others.',
    LIST_ORDERS,
  ),
});

export type ListQueryInput = z.infer<typeof listQuerySchema>;

/** One page of links with the counters of the list header. */
export const linkPageSchema = pagedResponseSchema(linkSchema, {
  summary: z.object({
    /** The number of links, ignoring the filters. */
    allLinks: z.number().int(),
    /** The sum of the click counts of all links, ignoring the filters. */
    allClicks: z.number().int(),
    /** The sum of the click counts of the matching links. */
    matchedClicks: z.number().int(),
  }),
}).meta({ id: 'LinkPage' });

export type LinkPageBody = z.infer<typeof linkPageSchema>;
