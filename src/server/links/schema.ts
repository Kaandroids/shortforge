import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { users } from '../accounts/schema.js';

/**
 * Short links. The application writes every time column; none has a default. `url_normalized`
 * has a plain hash index: a B-tree entry cannot hold the longest URLs.
 */
export const links = pgTable(
  'links',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    keyword: text('keyword').notNull(),
    url: text('url').notNull(),
    urlNormalized: text('url_normalized').notNull(),
    title: text('title'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    clickCount: bigint('click_count', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    unique('links_keyword_unique').on(t.keyword),
    check('links_keyword_format', sql`${t.keyword} ~ '^[A-Za-z0-9_-]{1,100}$'`),
    check('links_url_length', sql`char_length(${t.url}) BETWEEN 1 AND 2048`),
    check('links_url_scheme', sql`${t.url} ~* '^https?://'`),
    check('links_title_length', sql`${t.title} IS NULL OR char_length(${t.title}) <= 1000`),
    check('links_click_count_nonnegative', sql`${t.clickCount} >= 0`),
    check('links_updated_after_created', sql`${t.updatedAt} >= ${t.createdAt}`),
    index('links_url_normalized_idx').using('hash', t.urlNormalized),
    index('links_created_at_idx').using(
      'btree',
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('links_click_count_idx').using(
      'btree',
      t.clickCount.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('links_created_by_idx').using('btree', t.createdBy),
  ],
);
