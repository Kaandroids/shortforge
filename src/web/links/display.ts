/** A short URL as people write it: without the scheme. */
export function displayShortUrl(shortUrl: string): string {
  return shortUrl.replace(/^https?:\/\//i, '');
}

/**
 * The ASCII (punycode) form of the host of a stored URL, when the URL was written with a Unicode
 * host; nothing for an ASCII host or an address that does not parse.
 */
export function asciiHostOf(url: string): string | undefined {
  const authority = /^https?:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(url)?.[1];
  // eslint-disable-next-line no-control-regex
  if (authority === undefined || /^[\u0000-\u007f]*$/.test(authority)) return undefined;
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}
