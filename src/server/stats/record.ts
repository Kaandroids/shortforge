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
