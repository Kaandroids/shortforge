import { isIP } from 'node:net';
import { asc, eq, sql } from 'drizzle-orm';
import {
  checkKeyword,
  checkTitle,
  checkUrl,
  isReservedKeyword,
  MAX_TITLE_LENGTH,
  type Refusal,
} from '../../shared/links.js';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import {
  audit,
  type AuditActor,
  type Config,
  type Db,
  type DbTransaction,
} from '../operations/index.js';
import { LINKS_LOCK_NAMESPACE, urlLockKey } from './lock.js';
import { toRecord, type LinkRecord } from './record.js';
import { LinkRefusal } from './rules.js';
import { links } from './schema.js';

export interface CreateLinkInput {
  url: string;
  /** Absent or null: generate one. An empty string is refused. */
  keyword?: string | null;
  title?: string | null;
}

export interface CreateLinkContext {
  /** Named in the audit event. */
  actor: AuditActor;
  /** Stored in `created_by`. Default: the actor's id when it is a user id, else NULL. */
  createdBy?: string | null;
  requestId?: string;
  /** Every read and write runs in this transaction, the writes in a savepoint. */
  tx?: DbTransaction;
  /** Default now; `updated_at` gets the same value. */
  createdAt?: Date;
  /** Default 0; a whole number of 0 or more. */
  clickCount?: number;
  /** A missing title stays null instead of being fetched or set to the URL. */
  skipTitleFetch?: boolean;
  /** Default true; false writes no `link.created` event. */
  audit?: boolean;
}

export interface CreateLinkResult {
  outcome: 'created' | 'existing';
  link: LinkRecord;
}

/** Fetches the title of a page; never throws and answers null when there is none. */
export type TitleFetcher = (url: string) => Promise<string | null>;

export interface CreateDeps {
  db: Db;
  config: Config;
  fetchTitle: TitleFetcher;
  randomKeyword: (length: number) => string;
  /** The addresses of the site's own host, to refuse a long URL that is one of them. */
  ownAddresses: () => Promise<readonly string[]>;
}

/** Random keywords are drawn at most this many times per creation. */
export const KEYWORD_ATTEMPTS = 10;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refuse(refusal: Refusal): never {
  throw new LinkRefusal(refusal.code, refusal.message);
}

/**
 * An address in the form the URL parser writes it, so that two spellings compare equal; an
 * IPv4-mapped IPv6 address (dotted or hexadecimal) is the IPv4 address it carries.
 */
function canonicalAddress(address: string): string {
  if (isIP(address) !== 6) return address;
  let host: string;
  try {
    host = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return address.toLowerCase();
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped === null) return host;
  const high = Number.parseInt(mapped[1] ?? '', 16);
  const low = Number.parseInt(mapped[2] ?? '', 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export async function refuseOwnAddress(
  host: string,
  own: CreateDeps['ownAddresses'],
): Promise<void> {
  const literal = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(literal) === 0) return;
  const addresses = await own();
  const wanted = canonicalAddress(literal);
  if (addresses.some((address) => canonicalAddress(address) === wanted)) {
    throw new LinkRefusal('short_url_loop', 'links.shortUrlLoop');
  }
}

/** The first `max` code points of `text`. */
function cutCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  return Array.from(text).slice(0, max).join('');
}

/**
 * The one creation path. Checks every rule, answers an existing link when duplicates are off,
 * fetches a missing title outside any transaction, then inserts under an advisory lock.
 */
export async function createLink(
  deps: CreateDeps,
  input: CreateLinkInput,
  context: CreateLinkContext,
): Promise<CreateLinkResult> {
  const { db, config } = deps;
  const clickCount = context.clickCount ?? 0;
  if (!Number.isSafeInteger(clickCount) || clickCount < 0) {
    throw new TypeError('clickCount must be a whole number of 0 or more');
  }

  // 1. Rules: the first failure refuses, and nothing has been written.
  const checkedUrl = checkUrl(input.url, config.publicUrl);
  if (!checkedUrl.ok) return refuse(checkedUrl);
  await refuseOwnAddress(checkedUrl.host, deps.ownAddresses);
  const given = input.keyword ?? undefined;
  if (given !== undefined) {
    const checked = checkKeyword(given);
    if (!checked.ok) return refuse(checked);
  }
  let title = '';
  if (input.title !== undefined && input.title !== null) {
    const checked = checkTitle(input.title);
    if (!checked.ok) return refuse(checked);
    title = checked.title;
  }
  const { url, normalized } = checkedUrl;

  // 2. An existing URL answers at once, when duplicates are off.
  const q: Db | DbTransaction = context.tx ?? db;
  const duplicatesOff = !config.allowDuplicateUrls;
  if (duplicatesOff) {
    const existing = await findExisting(q, normalized);
    if (existing !== undefined) return { outcome: 'existing', link: existing };
  }

  // 3. A taken keyword is refused before any title is fetched; the constraint stays the guarantee.
  if (given !== undefined) {
    const [taken] = await q.select({ id: links.id }).from(links).where(eq(links.keyword, given));
    if (taken !== undefined) throw new LinkRefusal('keyword_taken', 'links.keywordTaken');
  }

  // 4. The title. A fetch never runs inside a transaction, so with a caller's one there is none.
  let stored: string | null = title === '' ? null : title;
  if (stored === null && context.skipTitleFetch !== true) {
    const fetched = context.tx === undefined ? await deps.fetchTitle(url) : null;
    const text = fetched === null || fetched === '' ? url : fetched;
    // A URL is longer than a title may be; a fallback title is cut, never refused.
    stored = cutCodePoints(text, MAX_TITLE_LENGTH);
  }

  // 5. One transaction, or a savepoint inside the caller's one.
  const createdAt = context.createdAt ?? new Date();
  const createdBy =
    context.createdBy !== undefined
      ? context.createdBy
      : uuidPattern.test(context.actor.id)
        ? context.actor.id
        : null;
  const result = await q.transaction(async (trx): Promise<CreateLinkResult> => {
    if (duplicatesOff) {
      await trx.execute(
        sql`SELECT pg_advisory_xact_lock(${LINKS_LOCK_NAMESPACE}, ${urlLockKey(normalized)})`,
      );
      const existing = await findExisting(trx, normalized);
      if (existing !== undefined) return { outcome: 'existing', link: existing };
    }
    const insert = async (keyword: string): Promise<LinkRecord | undefined> => {
      const [row] = await trx
        .insert(links)
        .values({
          keyword,
          url,
          urlNormalized: normalized,
          title: stored,
          createdAt,
          updatedAt: createdAt,
          createdBy,
          clickCount,
        })
        .onConflictDoNothing({ target: links.keyword })
        .returning();
      return row === undefined ? undefined : toRecord(row);
    };
    if (given !== undefined) {
      const link = await insert(given);
      if (link === undefined) throw new LinkRefusal('keyword_taken', 'links.keywordTaken');
      return { outcome: 'created', link };
    }
    for (let attempt = 0; attempt < KEYWORD_ATTEMPTS; attempt++) {
      const keyword = deps.randomKeyword(config.keywordLength);
      if (isReservedKeyword(keyword)) continue;
      const link = await insert(keyword);
      if (link !== undefined) return { outcome: 'created', link };
    }
    throw problem.unavailable(t('links.noFreeKeyword'));
  });

  // 6. The audit event names the link, never its URL or title.
  if (result.outcome === 'created' && context.audit !== false) {
    audit('link.created', context.actor, {
      requestId: context.requestId,
      linkId: result.link.id,
      keyword: result.link.keyword,
    });
  }
  return result;
}

/** The oldest link with this normalised URL. */
async function findExisting(
  q: Db | DbTransaction,
  normalized: string,
): Promise<LinkRecord | undefined> {
  const [row] = await q
    .select()
    .from(links)
    .where(eq(links.urlNormalized, normalized))
    .orderBy(asc(links.createdAt), asc(links.id))
    .limit(1);
  return row === undefined ? undefined : toRecord(row);
}
