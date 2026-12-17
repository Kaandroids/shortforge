import { and, count, desc, asc, eq, gt, gte, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  CLICK_OPS,
  DATE_OPS,
  LIST_FIELDS,
  LIST_ORDERS,
  LIST_SORTS,
  MAX_WILDCARDS,
  type ListQueryInput,
} from '../../shared/links.js';
import { problem, type FieldError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import { usernamesById } from '../accounts/index.js';
import { getLogger, type Db, type DbTransaction } from '../operations/index.js';
import { dayStart, nextDayStart } from '../../shared/days.js';
import { toRecord, type LinkRecord } from './record.js';
import { links } from './schema.js';

type Queryable = Db | DbTransaction;

type Field = (typeof LIST_FIELDS)[number];
type Sort = (typeof LIST_SORTS)[number];
type Order = (typeof LIST_ORDERS)[number];

/** A list request whose values and combinations have been checked. */
export interface ListQuery {
  /** The search text as typed; undefined when not given. */
  q: string | undefined;
  field: Field;
  clicks: { op: 'gt' | 'lt'; value: number } | undefined;
  /** `to` is set only for `between`. Days are `YYYY-MM-DD` in the site time zone. */
  dates: { op: 'before' | 'after' | 'between'; from: string; to: string | undefined } | undefined;
  sort: Sort;
  order: Order;
  page: number;
  pageSize: number;
}

export interface LinkList {
  items: LinkRecord[];
  /** The number of matching links. */
  totalItems: number;
  /** The names of the creators of the items, read in the same snapshot. */
  usernames: Map<string, string>;
  summary: { allLinks: number; allClicks: number; matchedClicks: number };
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function given(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function choice<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  field: string,
  errors: FieldError[],
): T | undefined {
  const text = given(value);
  if (text === undefined) return undefined;
  const found = allowed.find((item) => item === text);
  if (found === undefined) {
    errors.push({ field, message: t('links.list.choice', { values: allowed.join(', ') }) });
  }
  return found;
}

/** True for a real day from 1970-01-01 to 9999-12-31. */
function isDay(text: string): boolean {
  const match = DAY.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1970 || year > 9999) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/** Merges runs of `*` into one. */
export function mergeWildcards(text: string): string {
  return text.replace(/\*{2,}/g, '*');
}

/**
 * The `ILIKE` pattern of a search text: runs of `*` merged, `\`, `%` and `_` escaped so that they
 * match themselves, `*` turned into `%`, and the whole wrapped in `%`. Use with `ESCAPE '\'`.
 */
export function searchPattern(text: string): string {
  const escaped = mergeWildcards(text).replace(/[\\%_]/g, (char) => `\\${char}`);
  return `%${escaped.replaceAll('*', '%')}%`;
}

/**
 * Checks the values of a list request and their combinations. Throws a validation problem whose
 * fields are named `query.<name>`; no SQL has run by then.
 */
export function parseListQuery(input: ListQueryInput): ListQuery {
  const errors: FieldError[] = [];
  const fail = (field: string, message: string) =>
    errors.push({ field: `query.${field}`, message });

  const q = given(input.q);
  if (q !== undefined && (mergeWildcards(q).match(/\*/g) ?? []).length > MAX_WILDCARDS) {
    fail('q', t('links.list.wildcards'));
  }
  const field = choice(input.field, LIST_FIELDS, 'query.field', errors) ?? 'all';

  // Clicks
  const clicksOp = choice(input.clicksOp, CLICK_OPS, 'query.clicksOp', errors);
  const clicksText = given(input.clicks);
  let clicksValue: number | undefined;
  if (clicksText !== undefined) {
    if (/^[0-9]{1,9}$/.test(clicksText)) clicksValue = Number(clicksText);
    else fail('clicks', t('links.list.clicks'));
    if (given(input.clicksOp) === undefined) fail('clicksOp', t('links.list.clicksOp'));
  }
  const clicks =
    clicksOp !== undefined && clicksValue !== undefined
      ? { op: clicksOp, value: clicksValue }
      : undefined;

  // Dates
  const dateOp = choice(input.dateOp, DATE_OPS, 'query.dateOp', errors);
  const from = given(input.dateFrom);
  const to = given(input.dateTo);
  for (const [name, value] of [
    ['dateFrom', from],
    ['dateTo', to],
  ] as const) {
    if (value !== undefined && !isDay(value)) fail(name, t('links.list.date'));
  }
  let dates: ListQuery['dates'];
  if (given(input.dateOp) === undefined) {
    if (from !== undefined || to !== undefined) fail('dateOp', t('links.list.dateOp'));
  } else if (dateOp !== undefined) {
    if (from === undefined) fail('dateFrom', t('links.list.dateGive'));
    if (dateOp === 'between' && to === undefined) fail('dateTo', t('links.list.dateGive'));
    if (
      dateOp === 'between' &&
      from !== undefined &&
      to !== undefined &&
      isDay(from) &&
      isDay(to)
    ) {
      if (to < from) fail('dateTo', t('links.list.dateOrder'));
    }
    if (from !== undefined && isDay(from)) {
      dates = {
        op: dateOp,
        from,
        to: dateOp === 'between' && to !== undefined && isDay(to) ? to : undefined,
      };
    }
  }

  const sort = choice(input.sort, LIST_SORTS, 'query.sort', errors) ?? 'createdAt';
  const order =
    choice(input.order, LIST_ORDERS, 'query.order', errors) ??
    (sort === 'createdAt' || sort === 'clicks' ? 'desc' : 'asc');

  if (errors.length > 0) throw problem.validation(errors);
  return { q, field, clicks, dates, sort, order, page: input.page, pageSize: input.pageSize };
}

const ESCAPE = sql.raw(`ESCAPE '\\'`);

function matches(column: typeof links.keyword | typeof links.url | typeof links.title, p: string) {
  return sql`${column} ILIKE ${p} ${ESCAPE}`;
}

/** The `WHERE` clauses of a query, combined with AND; the search is one parenthesised OR. */
function conditions(query: ListQuery, timeZone: string): SQL[] {
  const clauses: SQL[] = [];
  if (query.q !== undefined) {
    const pattern = searchPattern(query.q);
    const search =
      query.field === 'all'
        ? or(
            matches(links.keyword, pattern),
            matches(links.url, pattern),
            matches(links.title, pattern),
          )
        : matches(links[query.field], pattern);
    if (search !== undefined) clauses.push(search);
  }
  if (query.clicks !== undefined) {
    clauses.push(
      query.clicks.op === 'gt'
        ? gt(links.clickCount, query.clicks.value)
        : lt(links.clickCount, query.clicks.value),
    );
  }
  if (query.dates !== undefined) {
    const { op, from, to } = query.dates;
    if (op === 'before') clauses.push(lt(links.createdAt, dayStart(from, timeZone)));
    else if (op === 'after') clauses.push(gte(links.createdAt, dayStart(from, timeZone)));
    else {
      clauses.push(gte(links.createdAt, dayStart(from, timeZone)));
      if (to !== undefined) {
        const end = nextDayStart(to, timeZone);
        // Past the year 9999 nothing is later, so the upper bound drops out.
        if (end.getUTCFullYear() <= 9999) clauses.push(lt(links.createdAt, end));
      }
    }
  }
  return clauses;
}

// Fixed maps from the checked values to the column expressions: no text of the request becomes SQL.
const SORT_COLUMNS: Record<Sort, SQL> = {
  createdAt: sql`${links.createdAt}`,
  keyword: sql`${links.keyword}`,
  url: sql`${links.url}`,
  // What the table shows: the title, or the URL when there is none.
  title: sql`coalesce(${links.title}, ${links.url})`,
  clicks: sql`${links.clickCount}`,
};
const ORDER_KEYWORDS: Record<Order, (column: SQL) => SQL> = {
  asc: (column) => asc(column),
  desc: (column) => desc(column),
};

export const STATEMENT_TIMEOUT = '5s';

/** `count(*)` and the sum of the click counts of all links, from one query. */
export async function getLinkTotals(db: Queryable): Promise<{ links: number; clicks: number }> {
  const [row] = await db
    .select({ links: count(), clicks: sql<string>`coalesce(sum(${links.clickCount}), 0)` })
    .from(links);
  return { links: Number(row?.links ?? 0), clicks: Number(row?.clicks ?? 0) };
}

/** The links with the same normalised URL as `linkId`, itself included, by id; `[]` if unknown. */
export async function getLinksWithSameUrl(
  db: Queryable,
  linkId: number,
): Promise<{ id: number; keyword: string }[]> {
  const same = db
    .select({ urlNormalized: links.urlNormalized })
    .from(links)
    .where(eq(links.id, linkId));
  return db
    .select({ id: links.id, keyword: links.keyword })
    .from(links)
    .where(eq(links.urlNormalized, sql`(${same})`))
    .orderBy(asc(links.id));
}

/** The select of the page: the one statement `listLinks` runs for the rows. */
export function pageSelect(db: Queryable, query: ListQuery, timeZone: string) {
  return db
    .select()
    .from(links)
    .where(and(...conditions(query, timeZone)))
    .orderBy(ORDER_KEYWORDS[query.order](SORT_COLUMNS[query.sort]), desc(links.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
}

export interface ListDeps {
  db: Db;
  siteTimezone: string;
  /** Test seam: runs inside the list transaction after its settings are made. */
  inTransaction?: (tx: DbTransaction) => Promise<void>;
}

function isStatementTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    if ((current as { code?: unknown }).code === '57014') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * One page of the links that match `query`, with the counters. The three reads share one
 * snapshot, so the page and its totals agree, and the transaction is read-only and limited to 5 s.
 */
export async function listLinks(
  deps: ListDeps,
  query: ListQuery,
  context: { requestId?: string } = {},
): Promise<LinkList> {
  const where = and(...conditions(query, deps.siteTimezone));
  try {
    return await deps.db.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = ${sql.raw(`'${STATEMENT_TIMEOUT}'`)}`);
        await deps.inTransaction?.(tx);
        const totals = await getLinkTotals(tx);
        const [matched] = await tx
          .select({
            total: count(),
            clicks: sql<string>`coalesce(sum(${links.clickCount}), 0)`,
          })
          .from(links)
          .where(where);
        const totalItems = Number(matched?.total ?? 0);
        const offset = (query.page - 1) * query.pageSize;
        const rows = offset >= totalItems ? [] : await pageSelect(tx, query, deps.siteTimezone);
        const items = rows.map(toRecord);
        const usernames = await usernamesById(
          tx,
          items.flatMap((item) => (item.createdBy === null ? [] : [item.createdBy])),
        );
        return {
          items,
          totalItems,
          usernames,
          summary: {
            allLinks: totals.links,
            allClicks: totals.clicks,
            matchedClicks: Number(matched?.clicks ?? 0),
          },
        };
      },
      { accessMode: 'read only', isolationLevel: 'repeatable read' },
    );
  } catch (error) {
    if (isStatementTimeout(error)) {
      // The SQLSTATE and the request id only: never the query text or its parameters.
      getLogger().warn(
        { requestId: context.requestId, sqlstate: '57014' },
        t('links.list.timeout'),
      );
      throw problem.unavailable();
    }
    throw error;
  }
}
