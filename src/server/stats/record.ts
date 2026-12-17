import { sql } from 'drizzle-orm';
import { dayOf } from '../../shared/days.js';
import { clickFieldsSchema, type ClickFields } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { incrementClickCount } from '../links/index.js';
import type { Config, Db, DbTransaction } from '../operations/index.js';
import { clickDaily, clickEvents } from './schema.js';

export interface RecordClickOptions {
  /** The time of the click; default the clock of the bound function. */
  occurredAt?: Date;
  /** The caller's transaction: nothing is begun or committed here. */
  tx?: DbTransaction;
}

export interface RecordDeps {
  db: Db;
  config: Pick<Config, 'siteTimezone'>;
  now: () => Date;
}

/**
 * Writes one click: the link's total, the event and the day's count, in one transaction (the
 * caller's `options.tx`, or one of its own). Answers false, with nothing written, when the link
 * no longer exists. A field outside the click rules throws a TypeError that names the fields and
 * never a value, before any query.
 */
export async function recordClick(
  deps: RecordDeps,
  linkId: number,
  fields: ClickFields,
  options: RecordClickOptions = {},
): Promise<boolean> {
  const checked = clickFieldsSchema.safeParse(fields);
  if (!checked.success) {
    const names = [...new Set(checked.error.issues.map((issue) => String(issue.path[0] ?? '')))];
    throw new TypeError(t('stats.clickFieldsInvalid', { fields: names.join(', ') }));
  }
  const occurredAt = options.occurredAt ?? deps.now();
  const day = dayOf(occurredAt, deps.config.siteTimezone);
  const { country, referrerHost, browser, os, device } = checked.data;
  const write = async (tx: DbTransaction): Promise<boolean> => {
    // The link row goes first: it serialises clicks on one link and a click against a delete.
    if (!(await incrementClickCount(tx, linkId))) return false;
    await tx
      .insert(clickEvents)
      .values({ linkId, occurredAt, country, referrerHost, browser, os, device });
    await tx
      .insert(clickDaily)
      .values({ linkId, day, count: 1 })
      .onConflictDoUpdate({
        target: [clickDaily.linkId, clickDaily.day],
        set: { count: sql`${clickDaily.count} + excluded.count` },
      });
    return true;
  };
  return options.tx !== undefined ? write(options.tx) : deps.db.transaction(write);
}

/** One imported day: `day` is `YYYY-MM-DD` in the site's time zone, `count` the clicks of that day. */
export interface HistoricalDay {
  day: string;
  count: number;
}

const MAX_COUNT = 2_147_483_647;
const ROWS_PER_STATEMENT = 1000;

function isRealDay(day: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match === null) return false;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1970) return false;
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, date);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === date
  );
}

/** Checks the entries and adds those of one day together; throws a TypeError naming no value. */
function mergeDays(days: readonly HistoricalDay[]): Map<string, number> {
  const merged = new Map<string, number>();
  for (const entry of days) {
    if (typeof entry.day !== 'string' || !isRealDay(entry.day)) {
      throw new TypeError(t('stats.historicalDaysInvalid', { reason: 'day' }));
    }
    if (!Number.isSafeInteger(entry.count) || entry.count < 1 || entry.count > MAX_COUNT) {
      throw new TypeError(t('stats.historicalDaysInvalid', { reason: 'count' }));
    }
    const sum = (merged.get(entry.day) ?? 0) + entry.count;
    if (sum > MAX_COUNT) throw new TypeError(t('stats.historicalDaysInvalid', { reason: 'count' }));
    merged.set(entry.day, sum);
  }
  return merged;
}

/**
 * Adds imported clicks per day to `click_daily` (upsert, so they add up with live clicks) and the
 * sum to the link's total, once, in one transaction (the caller's `options.tx`, or one of its
 * own). Answers false, with nothing written, when the link does not exist. An entry outside the
 * rules throws a TypeError before any query; a day count past the integer range fails in the
 * database and rolls the whole call back.
 */
export async function recordHistoricalDays(
  deps: Pick<RecordDeps, 'db'>,
  linkId: number,
  days: readonly HistoricalDay[],
  options: { tx?: DbTransaction } = {},
): Promise<boolean> {
  const merged = mergeDays(days);
  if (merged.size === 0) return true;
  const sum = [...merged.values()].reduce((a, b) => a + b, 0);
  const rows = [...merged].map(([day, count]) => ({ linkId, day, count }));
  const write = async (tx: DbTransaction): Promise<boolean> => {
    if (!(await incrementClickCount(tx, linkId, sum))) return false;
    for (let at = 0; at < rows.length; at += ROWS_PER_STATEMENT) {
      await tx
        .insert(clickDaily)
        .values(rows.slice(at, at + ROWS_PER_STATEMENT))
        .onConflictDoUpdate({
          target: [clickDaily.linkId, clickDaily.day],
          set: { count: sql`${clickDaily.count} + excluded.count` },
        });
    }
    return true;
  };
  return options.tx !== undefined ? write(options.tx) : deps.db.transaction(write);
}
