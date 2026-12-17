import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClickFields } from '../../shared/stats.js';
import { createLinks } from '../links/index.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { FIXTURE_ADDRESSES } from '../test/mmdb.js';
import { expectNoTrace, fixtureCountries } from '../test/stats.js';
import { createStats, type Stats } from './index.js';

const actor = { id: 'operator', username: 'operator' };
const fields: ClickFields = {
  country: 'GB',
  referrerHost: 'news.example.org',
  browser: 'Firefox',
  os: 'Linux',
  device: 'desktop',
};

describe.skipIf(skipWithoutDatabase)('recording clicks against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let captured: ReturnType<typeof captureLogger>;
  let nextKeyword = 0;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    captured = captureLogger();
    setLogger(captured.logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    captured.lines.length = 0;
  });

  const statsWith = (env: Record<string, string> = {}, now?: () => Date): Stats =>
    createStats({
      db,
      config: testConfig(env),
      log: captured.logger,
      countries: fixtureCountries(),
      ...(now === undefined ? {} : { now }),
    });

  async function link(config = testConfig()): Promise<number> {
    nextKeyword += 1;
    const created = await createLinks({
      db,
      config,
      fetchTitle: () => Promise.resolve(null),
    }).createLink(
      { url: `https://example.test/${nextKeyword}`, keyword: `k${nextKeyword}` },
      { actor },
    );
    return created.link.id;
  }

  async function events(linkId: number) {
    const result = await testDb.database.pool.query<{
      occurred_at: Date;
      country: string | null;
      referrer_host: string | null;
      browser: string | null;
      os: string | null;
      device: string | null;
    }>(
      `SELECT occurred_at, country, referrer_host, browser, os, device FROM click_events
       WHERE link_id = $1 ORDER BY id`,
      [linkId],
    );
    return result.rows;
  }
  async function days(linkId: number) {
    const result = await testDb.database.pool.query<{ day: string; count: number }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, count FROM click_daily WHERE link_id = $1 ORDER BY day`,
      [linkId],
    );
    return result.rows;
  }
  async function total(linkId: number): Promise<number> {
    const result = await testDb.database.pool.query<{ click_count: string }>(
      'SELECT click_count FROM links WHERE id = $1',
      [linkId],
    );
    return Number(result.rows[0]?.click_count);
  }

  it('records one click end to end: the event, the day and the total', async () => {
    const id = await link();
    const stats = statsWith();
    const at = new Date('2026-03-10T12:00:00Z');
    expect(await stats.recordClick(id, fields, { occurredAt: at })).toBe(true);
    expect(await events(id)).toEqual([
      {
        occurred_at: at,
        country: 'GB',
        referrer_host: 'news.example.org',
        browser: 'Firefox',
        os: 'Linux',
        device: 'desktop',
      },
    ]);
    expect(await days(id)).toEqual([{ day: '2026-03-10', count: 1 }]);
    expect(await total(id)).toBe(1);
  });

  it('stores null fields as they are and takes the time from the clock', async () => {
    const id = await link();
    const stats = statsWith({}, () => new Date('2026-05-05T05:05:05Z'));
    const none: ClickFields = {
      country: null,
      referrerHost: null,
      browser: null,
      os: null,
      device: null,
    };
    await stats.recordClick(id, none);
    const [row] = await events(id);
    expect(row).toMatchObject({ country: null, referrer_host: null, browser: null, os: null });
    expect(row?.occurred_at).toEqual(new Date('2026-05-05T05:05:05Z'));
  });

  it('raises the day count and the total with every click of a day', async () => {
    const id = await link();
    const stats = statsWith();
    await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-10T01:00:00Z') });
    await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-10T23:00:00Z') });
    await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-11T00:00:00Z') });
    expect(await days(id)).toEqual([
      { day: '2026-03-10', count: 2 },
      { day: '2026-03-11', count: 1 },
    ]);
    expect(await total(id)).toBe(3);
    expect(await events(id)).toHaveLength(3);
  });

  it('counts two clicks of one link at once without losing one', async () => {
    const id = await link();
    const stats = statsWith();
    const at = new Date('2026-03-10T12:00:00Z');
    await Promise.all(
      Array.from({ length: 8 }, () => stats.recordClick(id, fields, { occurredAt: at })),
    );
    expect(await days(id)).toEqual([{ day: '2026-03-10', count: 8 }]);
    expect(await total(id)).toBe(8);
  });

  describe('the day is cut in SITE_TIMEZONE', () => {
    it('puts 23:30 UTC of a winter day on the next day in Europe/Berlin', async () => {
      const id = await link();
      const stats = statsWith({ SITE_TIMEZONE: 'Europe/Berlin' });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-01-15T23:30:00Z') });
      expect(await days(id)).toEqual([{ day: '2026-01-16', count: 1 }]);
    });

    it('keeps 23:30 UTC on the same day in UTC and in New York', async () => {
      const utc = await link();
      await statsWith().recordClick(utc, fields, { occurredAt: new Date('2026-01-15T23:30:00Z') });
      expect(await days(utc)).toEqual([{ day: '2026-01-15', count: 1 }]);
      const york = await link();
      await statsWith({ SITE_TIMEZONE: 'America/New_York' }).recordClick(york, fields, {
        occurredAt: new Date('2026-01-15T23:30:00Z'),
      });
      expect(await days(york)).toEqual([{ day: '2026-01-15', count: 1 }]);
    });

    it('splits the day at the local midnight on a daylight-saving day', async () => {
      const id = await link();
      const stats = statsWith({ SITE_TIMEZONE: 'Europe/Berlin' });
      // 2026-03-29 in Berlin starts at 2026-03-28T23:00:00Z and ends at 2026-03-29T22:00:00Z.
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-28T22:59:59Z') });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-28T23:00:00Z') });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-29T21:59:59Z') });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-29T22:00:00Z') });
      expect(await days(id)).toEqual([
        { day: '2026-03-28', count: 1 },
        { day: '2026-03-29', count: 2 },
        { day: '2026-03-30', count: 1 },
      ]);
    });

    it('handles a zone with a half-hour offset', async () => {
      const id = await link();
      const stats = statsWith({ SITE_TIMEZONE: 'Asia/Kolkata' });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-06-01T18:29:59Z') });
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-06-01T18:30:00Z') });
      expect(await days(id)).toEqual([
        { day: '2026-06-01', count: 1 },
        { day: '2026-06-02', count: 1 },
      ]);
    });
  });

  describe('one transaction', () => {
    const failOnEvents = async () => {
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION sf_refuse_click() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql`);
      await db.execute(
        sql`CREATE TRIGGER sf_refuse_click BEFORE INSERT ON click_events
            FOR EACH ROW EXECUTE FUNCTION sf_refuse_click()`,
      );
    };
    const failOnEventsNoMore = async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS sf_refuse_click ON click_events`);
    };

    it('writes nothing when a write fails: the total, the event and the day stay as they were', async () => {
      const id = await link();
      const stats = statsWith();
      await stats.recordClick(id, fields, { occurredAt: new Date('2026-03-10T12:00:00Z') });
      await failOnEvents();
      try {
        await expect(stats.recordClick(id, fields)).rejects.toThrow();
      } finally {
        await failOnEventsNoMore();
      }
      expect(await total(id)).toBe(1);
      expect(await events(id)).toHaveLength(1);
      expect(await days(id)).toEqual([{ day: '2026-03-10', count: 1 }]);
    });

    it('uses the caller transaction without beginning or committing: a rollback leaves nothing', async () => {
      const id = await link();
      const stats = statsWith();
      class Rollback extends Error {}
      await expect(
        db.transaction(async (tx) => {
          expect(await stats.recordClick(id, fields, { tx })).toBe(true);
          // Visible inside the caller's transaction.
          const inside = await tx.execute(sql`SELECT count(*)::int AS n FROM click_events`);
          expect(inside.rows[0]).toEqual({ n: 1 });
          throw new Rollback();
        }),
      ).rejects.toBeInstanceOf(Rollback);
      expect(await total(id)).toBe(0);
      expect(await events(id)).toEqual([]);
      expect(await days(id)).toEqual([]);
    });

    it('commits with the caller when the caller commits', async () => {
      const id = await link();
      const stats = statsWith();
      await db.transaction(async (tx) => {
        await stats.recordClick(id, fields, { tx });
        await stats.recordClick(id, fields, { tx });
      });
      expect(await total(id)).toBe(2);
      expect(await events(id)).toHaveLength(2);
    });

    it('issues no BEGIN or COMMIT of its own on the caller transaction', async () => {
      const id = await link();
      const stats = statsWith();
      const statements: string[] = [];
      await db.transaction(async (tx) => {
        const client = (
          tx as unknown as { session: { client: { query: (...args: unknown[]) => unknown } } }
        ).session.client;
        const original = client.query.bind(client);
        client.query = (...args: unknown[]) => {
          const first = args[0];
          statements.push(
            typeof first === 'string' ? first : ((first as { text?: string }).text ?? ''),
          );
          return original(...args);
        };
        try {
          await stats.recordClick(id, fields, { tx });
        } finally {
          client.query = original;
        }
      });
      expect(statements.length).toBeGreaterThan(0);
      expect(
        statements.filter((text) => /^\s*(begin|commit|rollback|savepoint)/i.test(text)),
      ).toEqual([]);
    });

    it('leaves the caller transaction to the caller when a write fails', async () => {
      const id = await link();
      const stats = statsWith();
      await failOnEvents();
      try {
        await expect(
          db.transaction(async (tx) => {
            await stats.recordClick(id, fields, { tx });
          }),
        ).rejects.toThrow();
      } finally {
        await failOnEventsNoMore();
      }
      expect(await total(id)).toBe(0);
    });
  });

  it('answers false and writes nothing for a link that no longer exists', async () => {
    const id = await link();
    const stats = statsWith();
    await db.execute(sql`DELETE FROM links WHERE id = ${id}`);
    captured.lines.length = 0;
    expect(await stats.recordClick(id, fields)).toBe(false);
    const rows = await db.execute(
      sql`SELECT (SELECT count(*) FROM click_events)::int AS events,
                 (SELECT count(*) FROM click_daily)::int AS days`,
    );
    expect(rows.rows[0]).toEqual({ events: 0, days: 0 });
    expect(captured.lines).toEqual([]);
  });

  it('rejects invalid fields before any query, naming the fields only', async () => {
    const id = await link();
    const stats = statsWith();
    const secret = 'Acme-Tracker-u12345';
    const failure = await stats
      .recordClick(id, { ...fields, browser: secret as never })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe('click fields invalid: browser');
    expect(await total(id)).toBe(0);
    expect(await events(id)).toEqual([]);
    await expectNoTrace(db, captured.lines, [secret]);
  });

  describe('personal data (no address, user agent or full referrer is kept)', () => {
    it('stores and logs nothing of the address, the user agent or the referrer path', async () => {
      const id = await link();
      const stats = statsWith();
      const address = FIXTURE_ADDRESSES.gb;
      const userAgent =
        'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0 SecretAgentToken';
      const referrer = 'https://News.Example.org:8443/private/path?token=secret-token#frag';
      const derived = stats.deriveClickFields(address, userAgent, referrer);
      expect(derived).toEqual({
        country: 'GB',
        referrerHost: 'news.example.org',
        browser: 'Firefox',
        os: 'Linux',
        device: 'desktop',
      });
      await stats.recordClick(id, derived);
      // A click that fails on invalid fields logs only the field names.
      await stats.recordClick(id, { ...derived, country: address }).catch(() => undefined);
      await expectNoTrace(db, captured.lines, [
        address,
        'SecretAgentToken',
        'Mozilla',
        '/private/path',
        'secret-token',
        '8443',
        'frag',
      ]);
    });

    it.each([
      ['PUBLIC_STATS', 'false'],
      ['ALLOW_DUPLICATE_URLS', 'true'],
      ['CLICK_RETENTION_DAYS', '0'],
      ['LOG_LEVEL', 'fatal'],
    ])('still records a click with %s=%s', async (name, value) => {
      const env = { [name]: value };
      const id = await link(testConfig(env));
      const at = new Date();
      expect(await statsWith(env).recordClick(id, fields, { occurredAt: at })).toBe(true);
      expect(await events(id)).toHaveLength(1);
      expect(await days(id)).toHaveLength(1);
      expect(await total(id)).toBe(1);
    });

    it('has no setting that turns recording off', () => {
      const config = testConfig();
      expect(Object.keys(config).filter((name) => /click|record|track/i.test(name))).toEqual([
        'clickRetentionDays',
      ]);
    });
  });
});
