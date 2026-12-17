/** A short URL as people write it: without the scheme. */
export function displayShortUrl(shortUrl: string): string {
  return shortUrl.replace(/^https?:\/\//i, '');
}
