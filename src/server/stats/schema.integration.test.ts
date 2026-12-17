import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';

const now = '2026-01-01T00:00:00Z';

describe.skipIf(skipWithoutDatabase)('the click tables', () => {
  let testDb: TestDatabase;
  let linkId: number;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.database.pool.query('DELETE FROM links');
    const result = await testDb.database.pool.query<{ id: number }>(
      `INSERT INTO links (keyword, url, url_normalized, created_at, updated_at)
       VALUES ('abc', 'https://example.com/', 'https://example.com/', $1, $1) RETURNING id`,
      [now],
    );
    linkId = Number(result.rows[0]?.id);
  });

  async function rows<T extends object>(query: string, params: unknown[] = []): Promise<T[]> {
    return (await testDb.database.pool.query<T>(query, params)).rows;
  }

  /** Inserts an event; the arguments override the valid defaults. */
  function insertEvent(over: Record<string, string | number | null> = {}) {
    const row = {
      link_id: linkId,
      occurred_at: now,
      country: 'DE',
      referrer_host: 'example.org',
      browser: 'Chrome',
      os: 'Windows',
      device: 'desktop',
      ...over,
    };
    const names = Object.keys(row);
    return testDb.database.pool.query(
      `INSERT INTO click_events (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  }
  function insertDay(over: Record<string, string | number> = {}) {
    const row = { link_id: linkId, day: '2026-01-01', count: 1, ...over };
    const names = Object.keys(row);
    return testDb.database.pool.query(
      `INSERT INTO click_daily (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  }

  it('has the designed columns', async () => {
    const columns = await rows<{ table_name: string; column_name: string; is_nullable: string }>(
      `SELECT table_name, column_name, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('click_events', 'click_daily')
       ORDER BY table_name, column_name`,
    );
    expect(columns.map((c) => `${c.table_name}.${c.column_name}:${c.is_nullable}`)).toEqual([
      'click_daily.count:NO',
      'click_daily.day:NO',
      'click_daily.link_id:NO',
      'click_events.browser:YES',
      'click_events.country:YES',
      'click_events.device:YES',
      'click_events.id:NO',
      'click_events.link_id:NO',
      'click_events.occurred_at:NO',
      'click_events.os:YES',
      'click_events.referrer_host:YES',
    ]);
  });

  it('has no column named like an address, a user agent or a full referrer', async () => {
    const names = await rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('click_events', 'click_daily')`,
    );
    for (const { column_name: name } of names) {
      expect(name).not.toMatch(/^ip|_ip$|address|user_agent|^referrer$|referer/);
    }
  });

  it('has both foreign keys to links with ON DELETE CASCADE', async () => {
    const keys = await rows<{ table_name: string; delete_rule: string; target: string }>(
      `SELECT tc.table_name, rc.delete_rule, ccu.table_name AS target
       FROM information_schema.table_constraints tc
       JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name IN ('click_events', 'click_daily')
       ORDER BY tc.table_name`,
    );
    expect(keys).toEqual([
      { table_name: 'click_daily', delete_rule: 'CASCADE', target: 'links' },
      { table_name: 'click_events', delete_rule: 'CASCADE', target: 'links' },
    ]);
  });

  it('has the primary keys and the three indexes', async () => {
    const indexes = await rows<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename IN ('click_events', 'click_daily')
       ORDER BY indexname`,
    );
    const defined = Object.fromEntries(
      indexes.map((i) => [i.indexname, i.indexdef.replace(/^.* USING /, '')]),
    );
    expect(defined).toEqual({
      click_daily_day_idx: 'btree (day)',
      click_daily_link_id_day_pk: 'btree (link_id, day)',
      click_events_link_occurred_idx: 'btree (link_id, occurred_at)',
      click_events_occurred_at_idx: 'btree (occurred_at)',
      click_events_pkey: 'btree (id)',
    });
  });

  it('accepts a valid event and a valid day', async () => {
    await insertEvent();
    await insertEvent({
      country: null,
      referrer_host: null,
      browser: null,
      os: null,
      device: null,
    });
    await insertEvent({ referrer_host: 'a'.repeat(253), browser: 'b'.repeat(64) });
    await insertDay();
    expect(await rows('SELECT 1 FROM click_events')).toHaveLength(3);
    expect(await rows('SELECT 1 FROM click_daily')).toHaveLength(1);
  });

  it.each([
    ['a lower-case country', { country: 'de' }],
    ['a three-letter country', { country: 'DEU' }],
    ['a country of digits', { country: '12' }],
    ['a 254-character host', { referrer_host: 'a'.repeat(254) }],
    ['an empty host', { referrer_host: '' }],
    ['an upper-case host', { referrer_host: 'Example.org' }],
    ['a 65-character browser', { browser: 'b'.repeat(65) }],
    ['an empty browser', { browser: '' }],
    ['a 65-character operating system', { os: 'o'.repeat(65) }],
    ['the device robot', { device: 'robot' }],
    ['the device Desktop', { device: 'Desktop' }],
    ['an unknown link', { link_id: 999_999_999 }],
  ])('refuses an event with %s', async (_name, over) => {
    await expect(insertEvent(over)).rejects.toBeDefined();
  });

  it('allows the five devices', async () => {
    for (const device of ['desktop', 'mobile', 'tablet', 'bot', 'other']) {
      await insertEvent({ device });
    }
    expect(await rows('SELECT 1 FROM click_events')).toHaveLength(5);
  });

  it.each([
    ['a count of 0', { count: 0 }],
    ['a negative count', { count: -1 }],
    ['a count above the integer range', { count: 2_147_483_648 }],
    ['an unknown link', { link_id: 999_999_999 }],
  ])('refuses a day with %s', async (_name, over) => {
    await expect(insertDay(over)).rejects.toBeDefined();
  });

  it('refuses a second row for one link and day', async () => {
    await insertDay();
    await expect(insertDay({ count: 5 })).rejects.toMatchObject({ code: '23505' });
  });

  it('removes the events and the daily counts of a link with it', async () => {
    const other = await rows<{ id: number }>(
      `INSERT INTO links (keyword, url, url_normalized, created_at, updated_at)
       VALUES ('other', 'https://example.com/o', 'https://example.com/o', $1, $1) RETURNING id`,
      [now],
    );
    await insertEvent();
    await insertDay();
    await insertEvent({ link_id: Number(other[0]?.id) });
    await insertDay({ link_id: Number(other[0]?.id) });
    await testDb.database.pool.query('DELETE FROM links WHERE id = $1', [linkId]);
    expect(await rows('SELECT 1 FROM click_events WHERE link_id = $1', [linkId])).toEqual([]);
    expect(await rows('SELECT 1 FROM click_daily WHERE link_id = $1', [linkId])).toEqual([]);
    expect(await rows('SELECT 1 FROM click_events')).toHaveLength(1);
    expect(await rows('SELECT 1 FROM click_daily')).toHaveLength(1);
  });

  it('keeps the events and the daily counts when the keyword changes', async () => {
    await insertEvent();
    await insertDay();
    await testDb.database.pool.query(`UPDATE links SET keyword = 'renamed' WHERE id = $1`, [
      linkId,
    ]);
    expect(await rows('SELECT 1 FROM click_events WHERE link_id = $1', [linkId])).toHaveLength(1);
    expect(await rows('SELECT 1 FROM click_daily WHERE link_id = $1', [linkId])).toHaveLength(1);
  });
});
