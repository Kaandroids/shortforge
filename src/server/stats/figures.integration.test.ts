import { validate } from '@readme/openapi-parser';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { problemSchema } from '../../shared/problem.js';
import { linkStatsSchema, overallStatsSchema, type ClickFields } from '../../shared/stats.js';
import {
  runMigrations,
  setLogger,
  type Config,
  type Db,
  type DbTransaction,
} from '../operations/index.js';
import { bearerFor, createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { expectContract } from '../test/contract.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createTestLink } from '../test/links.js';
import { FIXTURE_ADDRESSES } from '../test/mmdb.js';
import { clickFrom, statsApp, type StatsTestApp } from '../test/stats.js';
import {
  breakdownCountsSql,
  bestDaySql,
  dailyRowsSql,
  hourlySql,
  recentSumsSql,
  topCountriesSql,
  topReferrersSql,
} from './figures.js';

const expectProblem = (response: LightMyRequestResponse, status: number) =>
  expectContract(response, status, problemSchema);

const actor = { id: 'operator', username: 'operator' };
const NOW = new Date('2026-12-17T10:30:00Z');

const none: ClickFields = {
  country: null,
  referrerHost: null,
  browser: null,
  os: null,
  device: null,
};
const click = (fields: Partial<ClickFields> = {}): ClickFields => ({ ...none, ...fields });

interface Built {
  built: StatsTestApp;
  app: FastifyInstance;
  auth: { authorization: string };
  config: Config;
}

describe.skipIf(skipWithoutDatabase)('the statistics endpoints against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let captured: ReturnType<typeof captureLogger>;
  let main: Built;
  let userId: string;
  const passwords = fakePasswords();
  let clock = NOW;
  /** Hooks the app under test runs inside every statistics read. */
  const hooks: ((tx: DbTransaction) => Promise<void>)[] = [];

  async function build(
    env: Record<string, string> = {},
    seams: { readLimitMs?: number } = {},
  ): Promise<Built> {
    const config = testConfig({ SITE_TIMEZONE: 'Europe/Berlin', ...env });
    const built = await statsApp(db, config, {
      // Clicks are recorded on the clock the figures are read with, not on the real date.
      redirect: { now: () => clock.getTime() },
      stats: {
        ...seams,
        now: () => clock,
        inReadTransaction: async (tx) => {
          for (const hook of hooks) await hook(tx);
        },
      },
    });
    return { built, app: built.app, auth: await bearerFor(db, userId), config };
  }

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    captured = captureLogger();
    setLogger(captured.logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    userId = (await createTestUser(db, { passwords })).id;
    main = await build();
  });
  afterAll(async () => {
    await main.app.close();
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    captured.lines.length = 0;
    clock = NOW;
    hooks.length = 0;
  });

  const get = (url: string, who: Built = main, headers = who.auth) =>
    who.app.inject({ method: 'GET', url: `/api/v1${url}`, headers });

  async function link(who: Built = main, createdAt = '2026-12-10T08:00:00Z') {
    const { link: created } = await createTestLink(who.built.links, actor);
    await db.execute(
      sql`UPDATE links SET created_at = ${createdAt}::timestamptz WHERE id = ${created.id}`,
    );
    return created;
  }

  const clickAt = (who: Built, linkId: number, at: string, fields: Partial<ClickFields> = {}) =>
    who.built.stats.recordClick(linkId, click(fields), { occurredAt: new Date(at) });

  /** The link of the main examples: twelve clicks, the best day tied between the 10th, 12th and 17th. */
  async function seeded(who: Built = main) {
    const created = await link(who);
    const gb = { country: 'GB' };
    await clickAt(who, created.id, '2026-12-16T23:30:00Z', { country: 'US' });
    await clickAt(who, created.id, '2026-12-17T09:15:00Z', {
      ...gb,
      referrerHost: 'news.example.org',
    });
    await clickAt(who, created.id, '2026-12-17T09:50:00Z', { country: 'JP' });
    await clickAt(who, created.id, '2026-12-17T10:10:00Z');
    for (const day of ['2026-12-10', '2026-12-12']) {
      for (let i = 0; i < 4; i++) {
        await clickAt(who, created.id, `${day}T12:0${i}:00Z`, {
          ...gb,
          referrerHost: day === '2026-12-10' ? 'a.example.org' : null,
        });
      }
    }
    return created;
  }

  describe('GET /links/:id/stats', () => {
    it('answers the figures of one link', async () => {
      const created = await seeded();
      const response = await get(`/links/${created.id}/stats`);
      expect(response.headers['cache-control']).toBe('no-store');
      const body = expectContract(response, 200, linkStatsSchema);

      expect(body.link).toEqual({
        id: created.id,
        keyword: created.keyword,
        shortUrl: `http://localhost:3000/${created.keyword}`,
        url: created.url,
        title: created.title,
        createdAt: '2026-12-10T08:00:00.000Z',
      });
      expect(body.timezone).toBe('Europe/Berlin');
      expect(body.range).toEqual({ from: '2026-11-18', to: '2026-12-17', granularity: 'day' });
      expect(body.total).toBe(12);

      expect(body.series).toHaveLength(30);
      const counts = Object.fromEntries(body.series.map((point) => [point.date, point.count]));
      expect(counts['2026-11-18']).toBe(0);
      expect(counts['2026-12-10']).toBe(4);
      expect(counts['2026-12-12']).toBe(4);
      // 23:30 UTC is already the next day in Berlin.
      expect(counts['2026-12-16']).toBe(0);
      expect(counts['2026-12-17']).toBe(4);

      expect(body.last24Hours).toHaveLength(24);
      expect(body.last24Hours[0]?.hour).toBe('2026-12-16T11:00:00.000Z');
      expect(body.last24Hours[23]?.hour).toBe('2026-12-17T10:00:00.000Z');
      const hours = body.last24Hours.map((hour) => hour.count);
      expect(hours.slice(12, 13)).toEqual([1]);
      expect(hours.slice(22)).toEqual([2, 1]);
      expect(hours.reduce((a, b) => a + b, 0)).toBe(4);

      expect(body.summary).toEqual({
        ranges: {
          '24h': { hits: 4, average: 0.17 },
          '7d': { hits: 8, average: 1.14 },
          '30d': { hits: 12, average: 0.4 },
          all: { hits: 12, average: 1.71 },
        },
        createdAt: '2026-12-10T08:00:00.000Z',
        // Three days tie with 4 clicks: the earliest wins.
        bestDay: { date: '2026-12-10', count: 4 },
      });

      expect(body.countries).toEqual({
        items: [
          { code: 'GB', name: 'United Kingdom', count: 9 },
          { code: 'JP', name: 'Japan', count: 1 },
          { code: 'US', name: 'United States', count: 1 },
        ],
        other: 0,
        unknown: 1,
      });
      expect(body.referrers).toEqual({
        items: [
          { host: 'a.example.org', count: 4 },
          { host: 'news.example.org', count: 1 },
        ],
        other: 0,
        direct: 7,
        referred: 5,
      });
      expect(body.breakdownFrom).toEqual({ date: '2026-11-18', retentionDays: 180 });
    });

    it('buckets by week and by month', async () => {
      const created = await seeded();
      const weeks = expectContract(
        await get(`/links/${created.id}/stats?from=2026-12-03&to=2026-12-17&granularity=week`),
        200,
        linkStatsSchema,
      );
      // Thursday the 3rd (cut), then Mondays the 7th and 14th.
      expect(weeks.series).toEqual([
        { date: '2026-12-03', count: 0 },
        { date: '2026-12-07', count: 8 },
        { date: '2026-12-14', count: 4 },
      ]);
      const months = expectContract(
        await get(`/links/${created.id}/stats?from=2026-11-20&to=2026-12-17&granularity=month`),
        200,
        linkStatsSchema,
      );
      expect(months.series).toEqual([
        { date: '2026-11-20', count: 0 },
        { date: '2026-12-01', count: 12 },
      ]);
      expect(months.total).toBe(12);
    });

    it('returns a single day as one point and keeps the summary relative to today', async () => {
      const created = await seeded();
      const body = expectContract(
        await get(`/links/${created.id}/stats?from=2026-12-12&to=2026-12-12`),
        200,
        linkStatsSchema,
      );
      expect(body.series).toEqual([{ date: '2026-12-12', count: 4 }]);
      expect(body.summary.ranges['7d'].hits).toBe(8);
      expect(body.countries.items).toEqual([{ code: 'GB', name: 'United Kingdom', count: 4 }]);
    });

    it('answers zeros, a null best day and no all-time average for a link made today', async () => {
      const created = await link(main, '2026-12-17T08:00:00Z');
      const body = expectContract(await get(`/links/${created.id}/stats`), 200, linkStatsSchema);
      expect(body.total).toBe(0);
      expect(body.series).toHaveLength(30);
      expect(body.series.every((point) => point.count === 0)).toBe(true);
      expect(body.summary.bestDay).toBeNull();
      expect(body.summary.ranges.all).toEqual({ hits: 0, average: null });
      expect(body.countries).toEqual({ items: [], other: 0, unknown: 0 });
      expect(body.referrers).toEqual({ items: [], other: 0, direct: 0, referred: 0 });
    });

    it('lists 20 hosts and the real sum of the rest as `other`', async () => {
      const created = await link();
      for (let host = 0; host < 22; host++) {
        // Host 0 has 22 clicks, host 21 has 1.
        for (let i = 0; i < 22 - host; i++) {
          await clickAt(main, created.id, '2026-12-15T12:00:00Z', {
            referrerHost: `host${String(host).padStart(2, '0')}.example.org`,
            country: host < 21 ? `${String.fromCharCode(65 + host)}A` : 'ZA',
          });
        }
      }
      await clickAt(main, created.id, '2026-12-15T12:00:00Z');
      const body = expectContract(await get(`/links/${created.id}/stats`), 200, linkStatsSchema);
      expect(body.referrers.items).toHaveLength(20);
      expect(body.referrers.items[0]).toEqual({ host: 'host00.example.org', count: 22 });
      expect(body.referrers.other).toBe(2 + 1);
      expect(body.referrers.referred).toBe(253);
      expect(body.referrers.direct).toBe(1);
      expect(body.countries.items).toHaveLength(20);
      // Hosts 20 and 21 (2 and 1 clicks) fall out of the list.
      expect(body.countries.other).toBe(2 + 1);
      expect(body.countries.unknown).toBe(1);
    });

    it('breaks ties between hosts by byte order', async () => {
      const created = await link();
      for (const host of ['b.example.org', 'c.example.org', 'a.example.org']) {
        await clickAt(main, created.id, '2026-12-15T12:00:00Z', { referrerHost: host });
      }
      const body = expectContract(await get(`/links/${created.id}/stats`), 200, linkStatsSchema);
      expect(body.referrers.items.map((item) => item.host)).toEqual([
        'a.example.org',
        'b.example.org',
        'c.example.org',
      ]);
    });

    it('starts the breakdowns where the retention period starts', async () => {
      const who = await build({ CLICK_RETENTION_DAYS: '2' });
      try {
        const created = await seeded(who);
        const body = expectContract(
          await get(`/links/${created.id}/stats`, who),
          200,
          linkStatsSchema,
        );
        // Kept days begin on 2026-12-16 plus one: whole days only.
        expect(body.breakdownFrom).toEqual({ date: '2026-12-16', retentionDays: 2 });
        expect(body.countries.items.reduce((sum, item) => sum + item.count, 0)).toBe(3);
        expect(body.countries.unknown).toBe(1);
        // The series still counts every day.
        expect(body.total).toBe(12);
        expect(body.series.reduce((sum, point) => sum + point.count, 0)).toBe(12);

        const past = expectContract(
          await get(`/links/${created.id}/stats?from=2026-12-01&to=2026-12-12`, who),
          200,
          linkStatsSchema,
        );
        expect(past.breakdownFrom.date).toBe('2026-12-16');
        expect(past.countries).toEqual({ items: [], other: 0, unknown: 0 });
        expect(past.referrers).toEqual({ items: [], other: 0, direct: 0, referred: 0 });
        expect(past.series.reduce((sum, point) => sum + point.count, 0)).toBe(8);
      } finally {
        await who.app.close();
      }
    });

    it('keeps breakdowns from the range start when events are kept forever', async () => {
      const who = await build({ CLICK_RETENTION_DAYS: '0' });
      try {
        const created = await seeded(who);
        const body = expectContract(
          await get(`/links/${created.id}/stats`, who),
          200,
          linkStatsSchema,
        );
        expect(body.breakdownFrom).toEqual({ date: '2026-11-18', retentionDays: 0 });
        expect(body.countries.items.reduce((sum, item) => sum + item.count, 0)).toBe(11);
      } finally {
        await who.app.close();
      }
    });

    it('cuts the hours in a zone with a half-hour offset', async () => {
      const who = await build({ SITE_TIMEZONE: 'Asia/Kolkata' });
      try {
        clock = new Date('2026-12-17T10:45:00Z');
        const created = await link(who);
        const body = expectContract(
          await get(`/links/${created.id}/stats`, who),
          200,
          linkStatsSchema,
        );
        expect(body.timezone).toBe('Asia/Kolkata');
        expect(body.last24Hours[0]?.hour).toBe('2026-12-16T11:30:00.000Z');
        expect(body.last24Hours[23]?.hour).toBe('2026-12-17T10:30:00.000Z');
      } finally {
        await who.app.close();
      }
    });

    it('answers 404 for an unknown link and 400 for a bad id', async () => {
      const missing = expectProblem(await get('/links/999999999/stats'), 404);
      expect(missing.detail).toBe('This link does not exist.');
      for (const id of ['abc', '0', '-1', '1.5', '99999999999999999999', '1;DROP']) {
        const bad = expectProblem(await get(`/links/${id}/stats`), 400);
        expect(bad.errors?.map((error) => error.field)).toEqual(['params.id']);
      }
    });

    it('answers 401 without credentials', async () => {
      const created = await link();
      const response = await get(`/links/${created.id}/stats`, main, {} as never);
      expectProblem(response, 401);
    });

    it.each([
      ['from=2026-12-02&to=2026-12-01', 'query.to', 'The end date is before the start date'],
      ['to=2026-12-18', 'query.to', 'The end date cannot be after today'],
      ['granularity=hour', 'query.granularity', 'Choose day, week or month'],
      ['from=2026-02-30', 'query.from', 'Use a date as YYYY-MM-DD'],
      ['to=2026-1-1', 'query.to', 'Use a date as YYYY-MM-DD'],
      ['from=1969-12-31', 'query.from', 'Use a date as YYYY-MM-DD'],
      ['from=-1', 'query.from', 'Use a date as YYYY-MM-DD'],
      ['from=2025-12-16', 'query.from', 'Choose a later start date or a coarser granularity'],
    ])('answers 400 naming the field for ?%s', async (query, field, message) => {
      const created = await link();
      const body = expectProblem(await get(`/links/${created.id}/stats?${query}`), 400);
      expect(body.errors?.[0]?.field).toBe(field);
      expect(body.errors?.[0]?.message).toContain(message);
    });

    it('refuses an unknown query parameter', async () => {
      const created = await link();
      expectProblem(await get(`/links/${created.id}/stats?includeSameUrl=true`), 400);
      expectProblem(await get(`/links/${created.id}/stats?from=2026-12-01&from=2026-12-02`), 400);
    });

    it('never runs SQL for a refused query', async () => {
      const created = await link();
      let reads = 0;
      hooks.push(() => {
        reads += 1;
        return Promise.resolve();
      });
      expectProblem(await get(`/links/${created.id}/stats?from=2026-02-30`), 400);
      expectProblem(await get('/links/abc/stats'), 400);
      expect(reads).toBe(0);
    });
  });

  describe('GET /stats', () => {
    it('answers totals, series and breakdowns over all links', async () => {
      await seeded();
      const second = await link();
      await clickAt(main, second.id, '2026-12-17T09:30:00Z', {
        country: 'GB',
        referrerHost: 'x.example.org',
      });
      await link();
      const body = expectContract(await get('/stats'), 200, overallStatsSchema);
      expect(body.timezone).toBe('Europe/Berlin');
      expect(body.totalLinks).toBe(3);
      expect(body.totalClicks).toBe(13);
      expect(body.series.reduce((sum, point) => sum + point.count, 0)).toBe(13);
      expect(body.series.find((point) => point.date === '2026-12-17')?.count).toBe(5);
      expect(body.summary.createdAt).toBeNull();
      expect(body.summary.ranges.all).toEqual({ hits: 13, average: null });
      expect(body.summary.ranges['24h'].hits).toBe(5);
      // The 17th has the most clicks of all links together: 4 and 1.
      expect(body.summary.bestDay).toEqual({ date: '2026-12-17', count: 5 });
      expect(body.countries.items[0]).toEqual({ code: 'GB', name: 'United Kingdom', count: 10 });
      expect(body.countries.unknown).toBe(1);
      expect(body.referrers.referred).toBe(6);
      expect(body.referrers.direct).toBe(7);
    });

    it('sums the days of several links in the best day', async () => {
      const a = await link();
      const b = await link();
      await clickAt(main, a.id, '2026-12-05T12:00:00Z');
      await clickAt(main, a.id, '2026-12-05T12:01:00Z');
      await clickAt(main, b.id, '2026-12-05T12:02:00Z');
      await clickAt(main, a.id, '2026-12-06T12:00:00Z');
      await clickAt(main, b.id, '2026-12-06T12:00:00Z');
      const body = expectContract(await get('/stats'), 200, overallStatsSchema);
      expect(body.summary.bestDay).toEqual({ date: '2026-12-05', count: 3 });
    });

    it('answers whole zeros with no links', async () => {
      const body = expectContract(await get('/stats'), 200, overallStatsSchema);
      expect(body.totalLinks).toBe(0);
      expect(body.totalClicks).toBe(0);
      expect(body.series).toHaveLength(30);
      expect(body.summary.bestDay).toBeNull();
      expect(body.summary.ranges.all).toEqual({ hits: 0, average: null });
    });

    it('has the totals of the link list summary', async () => {
      await seeded();
      const second = await link();
      await clickAt(main, second.id, '2026-12-01T09:30:00Z');
      const stats = expectContract(await get('/stats'), 200, overallStatsSchema);
      const list = (await get('/links')).json<{
        summary: { allLinks: number; allClicks: number };
      }>();
      expect(stats.totalLinks).toBe(list.summary.allLinks);
      expect(stats.totalClicks).toBe(list.summary.allClicks);
    });

    it('refuses what the link route refuses', async () => {
      expectProblem(await get('/stats', main, {} as never), 401);
      expectProblem(await get('/stats?to=2026-12-18'), 400);
      expectProblem(await get('/stats?granularity=hour'), 400);
      expectProblem(await get('/stats?nope=1'), 400);
    });
  });

  describe('what the figures never do', () => {
    const tables = async () =>
      (
        await db.execute<{ links: string; events: string; daily: string; clicks: string }>(sql`
          SELECT (SELECT count(*) FROM links)::text AS links,
                 (SELECT count(*) FROM click_events)::text AS events,
                 (SELECT count(*) FROM click_daily)::text AS daily,
                 (SELECT coalesce(sum(click_count), 0) FROM links)::text AS clicks`)
      ).rows[0];

    it('write no row, read in a read-only repeatable-read transaction with a 5 s timeout', async () => {
      const created = await seeded();
      const seen: Record<string, string>[] = [];
      hooks.push(async (tx) => {
        const rows = await tx.execute<Record<string, string>>(sql`
          SELECT current_setting('transaction_read_only') AS read_only,
                 current_setting('transaction_isolation') AS isolation,
                 current_setting('statement_timeout') AS timeout`);
        seen.push(rows.rows[0] ?? {});
      });
      const before = await tables();
      expectContract(await get(`/links/${created.id}/stats`), 200, linkStatsSchema);
      expectContract(await get('/stats'), 200, overallStatsSchema);
      expect(await tables()).toEqual(before);
      expect(seen).toEqual([
        { read_only: 'on', isolation: 'repeatable read', timeout: '5s' },
        { read_only: 'on', isolation: 'repeatable read', timeout: '5s' },
      ]);
    });

    it('put no client address or user agent in any answer', async () => {
      const created = await link(main, '2026-12-17T08:00:00Z');
      const agent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36';
      const address = FIXTURE_ADDRESSES.gb;
      for (let i = 0; i < 3; i++) {
        const response = await clickFrom(main.app, created.keyword, {
          remoteAddress: address,
          userAgent: agent,
          referrer: 'https://news.example.org/secret/path?token=1',
        });
        expect(response.statusCode).toBe(302);
      }
      await main.built.redirect.clicksIdle();
      const link1 = (await get(`/links/${created.id}/stats`)).body;
      const all = (await get('/stats')).body;
      expect(JSON.parse(link1)).toMatchObject({ countries: { items: [{ code: 'GB', count: 3 }] } });
      for (const body of [link1, all]) {
        for (const secret of [address, 'Mozilla', 'secret/path', 'token=1']) {
          expect(body).not.toContain(secret);
        }
      }
      expect(Object.keys(JSON.parse(link1) as object).sort()).toEqual([
        'breakdownFrom',
        'countries',
        'last24Hours',
        'link',
        'range',
        'referrers',
        'series',
        'summary',
        'timezone',
        'total',
      ]);
    });
  });

  describe('the read gate', () => {
    it('refuses a third read after 1 s with 503 and Retry-After, and redirects still answer', async () => {
      const created = await link();
      let entered = 0;
      hooks.push(async (tx) => {
        entered += 1;
        if (entered <= 2) await tx.execute(sql`SELECT pg_sleep(2)`);
      });
      const slowA = get(`/links/${created.id}/stats`);
      const slowB = get('/stats');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(entered).toBe(2);

      const started = Date.now();
      const refused = await get('/stats');
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(900);
      expect(waited).toBeLessThan(1800);
      const problem = expectProblem(refused, 503);
      expect(refused.headers['retry-after']).toBe('5');
      expect(problem.retryAfter).toBe(5);
      expect(entered).toBe(2);

      // A redirect while both reads are still in flight is not delayed by them.
      const redirectStart = Date.now();
      const redirected = await clickFrom(main.app, created.keyword);
      expect(redirected.statusCode).toBe(302);
      expect(Date.now() - redirectStart).toBeLessThan(500);

      expect((await slowA).statusCode).toBe(200);
      expect((await slowB).statusCode).toBe(200);
      // The places are free again.
      expect((await get('/stats')).statusCode).toBe(200);
    });

    const publicGet = (keyword: string) =>
      main.app.inject({ method: 'GET', url: `/api/v1/public/stats/${keyword}` });

    it('keeps one place for admin reads while a public read is slow', async () => {
      const a = await link();
      const b = await link();
      let entered = 0;
      hooks.push(async (tx) => {
        entered += 1;
        if (entered === 1) await tx.execute(sql`SELECT pg_sleep(2)`);
      });
      const slow = publicGet(a.keyword);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(entered).toBe(1);

      // The admin read takes the second place at once.
      const adminStart = Date.now();
      expect((await get('/stats')).statusCode).toBe(200);
      expect(Date.now() - adminStart).toBeLessThan(500);

      // A second public read has no place of its own: it waits, then is refused.
      const waitStart = Date.now();
      const refused = await publicGet(b.keyword);
      expect(Date.now() - waitStart).toBeGreaterThanOrEqual(900);
      expectProblem(refused, 503);
      expect(refused.headers['retry-after']).toBe('5');
      expect((await slow).statusCode).toBe(200);
    });

    it('answers a kept public answer at once while both places are taken', async () => {
      const created = await link();
      expect((await publicGet(created.keyword)).statusCode).toBe(200);
      let entered = 0;
      hooks.push(async (tx) => {
        entered += 1;
        await tx.execute(sql`SELECT pg_sleep(1.5)`);
      });
      const slow = [get('/stats'), get(`/links/${created.id}/stats`)];
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(entered).toBe(2);
      const started = Date.now();
      expect((await publicGet(created.keyword)).statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(300);
      expect(entered).toBe(2);
      for (const response of await Promise.all(slow)) expect(response.statusCode).toBe(200);
    });

    it('answers a redirect in time with two slow statistics reads in flight', async () => {
      const created = await link();
      let entered = 0;
      hooks.push(async (tx) => {
        entered += 1;
        if (entered <= 2) await tx.execute(sql`SELECT pg_sleep(1)`);
      });
      const reads = [get(`/links/${created.id}/stats`), get('/stats')];
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(entered).toBe(2);
      const started = Date.now();
      const redirected = await clickFrom(main.app, created.keyword);
      expect(redirected.statusCode).toBe(302);
      expect(redirected.headers['location']).toBe(created.url);
      expect(Date.now() - started).toBeLessThan(500);
      await main.built.redirect.clicksIdle();
      for (const read of reads) expect((await read).statusCode).toBe(200);
    });

    it('answers 503 with Retry-After 5 when a statistics query runs over its limit', async () => {
      const created = await link();
      hooks.push(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '50ms'`);
        await tx.execute(sql`SELECT pg_sleep(1)`);
      });
      const response = await get(`/links/${created.id}/stats`);
      const problem = expectProblem(response, 503);
      expect(response.headers['retry-after']).toBe('5');
      expect(problem.retryAfter).toBe(5);
      const logged = main.built.lines.filter((line) => line['sqlstate'] === '57014');
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        msg: 'A statistics read took too long and was stopped',
        requestId: response.headers['x-request-id'],
      });
      expect(JSON.stringify(main.built.lines)).not.toContain('pg_sleep');
    });

    it('stops a read whose statements together run over its overall limit, with the same 503', async () => {
      const who = await build({}, { readLimitMs: 300 });
      try {
        const created = await link(who);
        hooks.push(async (tx) => {
          await tx.execute(sql`SELECT pg_sleep(0.5)`);
        });
        const response = await get(`/links/${created.id}/stats`, who);
        expectProblem(response, 503);
        expect(response.headers['retry-after']).toBe('5');
        expect(who.built.lines.some((line) => line['sqlstate'] === '57014')).toBe(true);
      } finally {
        await who.app.close();
      }
    });
  });

  describe('the query plans', () => {
    // These checks show that each query can use its index on a table with many links, with
    // sequential scans switched off. They do not claim what the planner picks on a small table.
    async function plan(query: ReturnType<typeof dailyRowsSql>): Promise<string> {
      await db.execute(sql`ANALYZE click_events`);
      await db.execute(sql`ANALYZE click_daily`);
      return db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const rows = await tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${query}`);
        return rows.rows.map((row) => row['QUERY PLAN']).join('\n');
      });
    }

    const b0 = new Date('2026-11-18T00:00:00Z');
    const t1 = new Date('2026-12-18T00:00:00Z');

    let linkId = 0;

    // Many links, so that the link of the test is a small part of the tables and the planner has
    // a reason to use the index that starts with the link.
    beforeEach(async () => {
      for (let n = 0; n < 25; n++) await link();
      await db.execute(sql`
        INSERT INTO click_events (link_id, occurred_at, country, referrer_host)
        SELECT l.id, '2026-12-01T12:00:00Z'::timestamptz + (g * interval '9 hours'),
               CASE WHEN g % 3 = 0 THEN NULL ELSE 'GB' END, 'h' || (g % 5) || '.example.org'
          FROM links l, generate_series(1, 40) g`);
      await db.execute(sql`
        INSERT INTO click_daily (link_id, day, count)
        SELECT l.id, d::date, 2
          FROM links l, generate_series('2026-11-01'::date, '2026-12-17'::date, interval '1 day') d`);
      linkId = Number(
        (await db.execute<{ id: string }>(sql`SELECT min(id) AS id FROM links`)).rows[0]?.id,
      );
    });

    it('reads the events of one link through its link and time index', async () => {
      for (const query of [
        breakdownCountsSql(linkId, b0, t1),
        topCountriesSql(linkId, b0, t1),
        topReferrersSql(linkId, b0, t1),
      ]) {
        const text = await plan(query);
        expect(text).toContain('click_events_link_occurred_idx');
        expect(text).not.toContain('Seq Scan');
        expect(text).toMatch(/occurred_at >= /);
        expect(text).toMatch(/occurred_at < /);
      }
    });

    it('reads the last 24 hours as a bounded range of an index', async () => {
      const text = await plan(hourlySql(linkId, new Date('2026-12-16T11:00:00Z')));
      // A day is a small part of the table: either index serves it, never a full read.
      expect(text).toMatch(/click_events_(link_occurred|occurred_at)_idx/);
      expect(text).not.toContain('Seq Scan');
      expect(text).toMatch(/occurred_at >= /);
      expect(text).toMatch(/occurred_at < /);
    });

    it('reads the events of all links through the time index', async () => {
      for (const query of [
        breakdownCountsSql(undefined, b0, t1),
        topCountriesSql(undefined, b0, t1),
        topReferrersSql(undefined, b0, t1),
        hourlySql(undefined, b0),
      ]) {
        const text = await plan(query);
        expect(text).toContain('click_events_occurred_at_idx');
        expect(text).not.toContain('Seq Scan');
      }
    });

    it('reads the days of one link through its key and of all links through the day index', async () => {
      for (const query of [
        dailyRowsSql(linkId, '2026-11-18', '2026-12-17'),
        recentSumsSql(linkId, '2026-12-17'),
      ]) {
        const text = await plan(query);
        expect(text).toContain('click_daily_link_id_day_pk');
      }
      for (const query of [
        dailyRowsSql(undefined, '2026-11-18', '2026-12-17'),
        recentSumsSql(undefined, '2026-12-17'),
      ]) {
        const text = await plan(query);
        expect(text).toContain('click_daily_day_idx');
      }
    });

    it('runs the accepted unbounded best-day query only over click_daily', async () => {
      const text = await plan(bestDaySql(undefined));
      expect(text).toContain('click_daily');
      expect(text).not.toContain('click_events');
    });
  });

  describe('the OpenAPI document', () => {
    it('lists both routes under the stats tag with their components', async () => {
      const response = await main.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      expect((await validate(JSON.parse(response.body) as never)).valid).toBe(true);
      const document = response.json<{
        paths: Record<
          string,
          Record<string, { tags?: string[]; security?: unknown; parameters?: { name: string }[] }>
        >;
        components: { schemas: Record<string, unknown> };
      }>();
      const link = document.paths['/links/{id}/stats']?.['get'];
      const overall = document.paths['/stats']?.['get'];
      expect(link?.tags).toEqual(['stats']);
      expect(overall?.tags).toEqual(['stats']);
      expect(link?.parameters?.map((parameter) => parameter.name).sort()).toEqual([
        'from',
        'granularity',
        'id',
        'to',
      ]);
      expect(overall?.parameters?.map((parameter) => parameter.name).sort()).toEqual([
        'from',
        'granularity',
        'to',
      ]);
      expect(link?.security).toBeUndefined();
      for (const name of [
        'LinkStats',
        'OverallStats',
        'StatsSummary',
        'CountryBreakdown',
        'ReferrerBreakdown',
      ]) {
        expect(document.components.schemas[name], name).toBeDefined();
      }
    });
  });
});
