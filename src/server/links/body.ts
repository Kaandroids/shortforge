import type { LinkBody } from '../../shared/links.js';
import type { LinkRecord } from './record.js';

/** The short URL of a keyword, built on the configured public address. */
export function shortUrlFor(publicUrl: string, keyword: string): string {
  return `${publicUrl}/${keyword}`;
}

/**
 * A record as the API's link object. `usernames` maps creator ids to names; a creator with no
 * entry (a deleted user) gives `null`.
 */
export function toLinkBody(
  record: LinkRecord,
  publicUrl: string,
  usernames: ReadonlyMap<string, string>,
): LinkBody {
  const username = record.createdBy === null ? undefined : usernames.get(record.createdBy);
  return {
    id: record.id,
    keyword: record.keyword,
    url: record.url,
    title: record.title,
    shortUrl: shortUrlFor(publicUrl, record.keyword),
    clickCount: record.clickCount,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    createdBy:
      record.createdBy === null || username === undefined
        ? null
        : { id: record.createdBy, username },
  };
}
