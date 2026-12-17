import { checkKeyword } from '../../shared/links.js';

/** The longest raw request URL that is looked at; a longer one is not a short link. */
const MAX_URL_LENGTH = 8192;

export type PathClass =
  | { kind: 'keyword'; keyword: string }
  | { kind: 'stats'; keyword: string }
  | { kind: 'prefix' }
  | { kind: 'not-found' };

/** `/https://…`, `/http://…` and the merged `/https:/…`, in any case of the scheme. */
const PREFIX = /^\/https?:\//i;
/** The `+` of a statistics path, or its percent-encoding. */
const STATS_SUFFIX = /(?:\+|%2B)$/i;

const notFound: PathClass = { kind: 'not-found' };

/**
 * Decides what a public path asks for, from the raw request URL as received: nothing is decoded,
 * so `%61bc` is not `abc`. One trailing slash and the query string are ignored. A path that starts
 * with an `http` or `https` scheme is a `prefix`; one that ends in `+` is the `stats` form of the
 * keyword before it. Whatever does not
 * pass the keyword rule (reserved words, dotted names, a second `/`, other characters) is
 * `not-found` and costs no lookup.
 */
export function classify(rawUrl: string): PathClass {
  if (rawUrl.length > MAX_URL_LENGTH) return notFound;
  const queryStart = rawUrl.indexOf('?');
  let path = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart);
  if (PREFIX.test(path)) return { kind: 'prefix' };
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (!path.startsWith('/')) return notFound;
  const rest = path.slice(1);
  const stats = STATS_SUFFIX.test(rest);
  const candidate = stats ? rest.replace(STATS_SUFFIX, '') : rest;
  if (!checkKeyword(candidate).ok) return notFound;
  return stats ? { kind: 'stats', keyword: candidate } : { kind: 'keyword', keyword: candidate };
}
