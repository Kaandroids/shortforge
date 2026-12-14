import { asc, eq, sql } from 'drizzle-orm';
import { checkKeyword, checkUrlForm } from '../../shared/links.js';
import type { Db, DbTransaction } from '../operations/index.js';
import { toRecord, type LinkRecord } from './record.js';
import { links } from './schema.js';

export type Queryable = Db | DbTransaction;

/** The link with exactly this keyword (case-sensitive), or undefined. A bad keyword runs no query. */
export async function findByKeyword(
  db: Queryable,
  keyword: string,
): Promise<{ id: number; url: string } | undefined> {
  if (!checkKeyword(keyword).ok) return undefined;
  const [row] = await db
    .select({ id: links.id, url: links.url })
    .from(links)
    .where(eq(links.keyword, keyword));
  return row;
}

/** Every link with the same normalised URL as `url`, oldest first; `[]` for an invalid URL. */
export async function findByUrl(
  db: Queryable,
  url: string,
): Promise<{ id: number; keyword: string; createdAt: Date; createdBy: string | null }[]> {
  const checked = checkUrlForm(url);
  if (!checked.ok) return [];
  return db
    .select({
      id: links.id,
      keyword: links.keyword,
      createdAt: links.createdAt,
      createdBy: links.createdBy,
    })
    .from(links)
    .where(eq(links.urlNormalized, checked.normalized))
    .orderBy(asc(links.createdAt), asc(links.id));
}

/** The link with this id, or undefined. */
export async function getLinkById(db: Queryable, id: number): Promise<LinkRecord | undefined> {
  const [row] = await db.select().from(links).where(eq(links.id, id));
  return row === undefined ? undefined : toRecord(row);
}

/**
 * Adds `by` (a whole number of 1 or more) to the click count, in the caller's transaction.
 * Answers whether the link exists.
 */
export async function incrementClickCount(
  tx: DbTransaction,
  linkId: number,
  by = 1,
): Promise<boolean> {
  if (!Number.isSafeInteger(by) || by < 1) {
    throw new TypeError('by must be a whole number of 1 or more');
  }
  const updated = await tx
    .update(links)
    .set({ clickCount: sql`${links.clickCount} + ${by}` })
    .where(eq(links.id, linkId))
    .returning({ id: links.id });
  return updated.length > 0;
}

/** `invalid` for a keyword that breaks the length or character rule, else reserved, taken or free. */
export async function isKeywordAvailable(
  db: Queryable,
  keyword: string,
): Promise<'free' | 'taken' | 'reserved' | 'invalid'> {
  const checked = checkKeyword(keyword);
  if (!checked.ok) return checked.code === 'keyword_reserved' ? 'reserved' : 'invalid';
  const [row] = await db.select({ id: links.id }).from(links).where(eq(links.keyword, keyword));
  return row === undefined ? 'free' : 'taken';
}
