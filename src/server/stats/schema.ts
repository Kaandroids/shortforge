import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { links } from '../links/schema.js';

/**
 * One row per click inside the retention period: the time and five coarse fields, all nullable.
 * No address, user agent or full referrer exists in any column. Removed with the link.
 */
export const clickEvents = pgTable(
  'click_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    linkId: bigint('link_id', { mode: 'number' })
      .notNull()
      .references(() => links.id, { onDelete: 'cascade' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    country: char('country', { length: 2 }),
    referrerHost: text('referrer_host'),
    browser: text('browser'),
    os: text('os'),
    device: text('device'),
  },
  (t) => [
    check('click_events_country_format', sql`${t.country} IS NULL OR ${t.country} ~ '^[A-Z]{2}$'`),
    check(
      'click_events_referrer_host_format',
      sql`${t.referrerHost} IS NULL OR (char_length(${t.referrerHost}) BETWEEN 1 AND 253 AND ${t.referrerHost} = lower(${t.referrerHost}))`,
    ),
    check(
      'click_events_browser_length',
      sql`${t.browser} IS NULL OR char_length(${t.browser}) BETWEEN 1 AND 64`,
    ),
    check('click_events_os_length', sql`${t.os} IS NULL OR char_length(${t.os}) BETWEEN 1 AND 64`),
    check(
      'click_events_device_value',
      sql`${t.device} IS NULL OR ${t.device} IN ('desktop', 'mobile', 'tablet', 'bot', 'other')`,
    ),
    index('click_events_link_occurred_idx').using('btree', t.linkId, t.occurredAt),
    index('click_events_occurred_at_idx').using('btree', t.occurredAt),
  ],
);

/** Clicks per link and day in `SITE_TIMEZONE` at write time. Kept as long as the link. */
export const clickDaily = pgTable(
  'click_daily',
  {
    linkId: bigint('link_id', { mode: 'number' })
      .notNull()
      .references(() => links.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    count: integer('count').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.linkId, t.day] }),
    check('click_daily_count_positive', sql`${t.count} >= 1`),
    // One index more than the statistics target named, added on purpose for the overall series.
    index('click_daily_day_idx').using('btree', t.day),
  ],
);
