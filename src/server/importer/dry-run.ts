import { createHash } from 'node:crypto';

/**
 * What the rolled-back batches of a dry run "created": the keywords, and the SHA-256 of each
 * normalised URL (32 bytes per link instead of the URL), so that a later batch finds a taken
 * keyword or a duplicate URL as a real run would find it in PostgreSQL.
 */
export class DryRunLedger {
  private readonly keywords = new Set<string>();
  private readonly urls = new Set<string>();

  hasKeyword(keyword: string): boolean {
    return this.keywords.has(keyword);
  }

  hasUrl(normalizedUrl: string): boolean {
    return this.urls.has(hash(normalizedUrl));
  }

  add(keyword: string, normalizedUrl: string): void {
    this.keywords.add(keyword);
    this.urls.add(hash(normalizedUrl));
  }
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('base64');
}
