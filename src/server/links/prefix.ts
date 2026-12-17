// `[^/]` is stricter than `.+`: `/https://` and `/https:///x` give nothing, so the redirect answers
// its not-found page instead of a form with an empty or malformed address.
const PREFIX = /^\/(https?):\/\/?([^/].*)$/i;

/**
 * The quick-shorten address for a request path of the form `/https://example.com/a?b=1`, or
 * undefined for any other path. The redirect route calls it with the raw request URL, query string
 * included, for a path that matches no keyword.
 *
 * The target is taken as received, still percent-encoded as the browser sent it, with the scheme
 * in lower case. `/https:/x` (a proxy that merged the slashes) counts as `https://x`. The answer is
 * a path without origin. Nothing is created and nothing is logged here: the raw path is the
 * visitor's data, and this function never writes it anywhere.
 */
export function resolvePrefixShorten(rawUrl: string): string | undefined {
  const match = PREFIX.exec(rawUrl);
  if (match === null) return undefined;
  const target = `${(match[1] ?? '').toLowerCase()}://${match[2] ?? ''}`;
  return `/admin/new?url=${encodeURIComponent(target)}`;
}
