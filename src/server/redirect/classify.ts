import { checkKeyword } from '../../shared/links.js';

/** The longest raw request URL that is looked at; a longer one is not a short link. */
const MAX_URL_LENGTH = 8192;

export type PathClass = { kind: 'keyword'; keyword: string } | { kind: 'not-found' };

const notFound: PathClass = { kind: 'not-found' };

/**
 * Decides what a public path asks for, from the raw request URL as received: nothing is decoded,
 * so `%61bc` is not `abc`. One trailing slash and the query string are ignored. Whatever does not
 * pass the keyword rule (reserved words, dotted names, a second `/`, other characters) is
 * `not-found` and costs no lookup.
 */
export function classify(rawUrl: string): PathClass {
  if (rawUrl.length > MAX_URL_LENGTH) return notFound;
  const queryStart = rawUrl.indexOf('?');
  let path = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart);
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (!path.startsWith('/')) return notFound;
  const candidate = path.slice(1);
  return checkKeyword(candidate).ok ? { kind: 'keyword', keyword: candidate } : notFound;
}
