import http from 'node:http';
import https from 'node:https';
import { validate } from '@readme/openapi-parser';
import { sql } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemSchema } from '../../shared/problem.js';
import { linkStatsSchema, publicLinkStatsSchema, type ClickFields } from '../../shared/stats.js';
import { runMigrations, setLogger, type Config, type Db } from '../operations/index.js';
import { bearerFor, createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { expectContract } from '../test/contract.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createTestLink } from '../test/links.js';
import { FIXTURE_ADDRESSES } from '../test/mmdb.js';
import { clickFrom, statsApp, type StatsTestApp } from '../test/stats.js';

const actor = { id: 'operator', username: 'operator' };
const NOW = new Date('2026-12-17T10:30:00Z');
const NOT_FOUND = 'This link does not exist.';

const none: ClickFields = {
  country: null,
  referrerHost: null,
  browser: null,
  os: null,
  device: null,
};

/** The exact member lists of a public answer, at every level. */
const PUBLIC_KEYS = {
  top: [
    'breakdownFrom',
    'countries',
    'last24Hours',
    'link',
    'range',
    'series',
    'summary',
    'timezone',
    'total',
  ],
  link: ['createdAt', 'keyword', 'shortUrl', 'title', 'url'],
  summary: ['bestDay', 'createdAt', 'ranges'],
  countries: ['items', 'other', 'unknown'],
};

describe.skipIf(skipWithoutDatabase)('the public statistics endpoint against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let captured: ReturnType<typeof captureLogger>;
  let userId: string;
  const passwords = fakePasswords();
  let clock = NOW;
  let reads = 0;
  const built: StatsTestApp[] = [];

  async function build(env: Record<string, string> = {}): Promise<StatsTestApp> {
    const config: Config = testConfig({ SITE_TIMEZONE: 'Europe/Berlin', ...env });
    const app = await statsApp(db, config, {
      // Clicks are recorded on the clock the figures are read with, not on the real date.
      redirect: { now: () => clock.getTime() },
      stats: {
        now: () => clock,
        inReadTransaction: () => {
          reads += 1;
          return Promise.resolve();
        },
      },
    });
    built.push(app);
    return app;
  }

  let main: StatsTestApp;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    captured = captureLogger();
    setLogger(captured.logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    userId = (await createTestUser(db, { passwords })).id;
    main = await build({ PUBLIC_STATS: 'true' });
  });
  afterAll(async () => {
    for (const app of built) await app.app.close();
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    clock = NOW;
    reads = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  const get = (url: string, who: StatsTestApp = main, remoteAddress = '198.51.100.7') =>
    who.app.inject({ method: 'GET', url: `/api/v1/public/stats${url}`, remoteAddress });

  async function seeded(createdAt = '2026-12-10T08:00:00Z') {
    const { link: created } = await createTestLink(main.links, actor);
    await db.execute(
      sql`UPDATE links SET created_at = ${createdAt}::timestamptz WHERE id = ${created.id}`,
    );
    const click = (at: string, fields: Partial<ClickFields> = {}) =>
      main.stats.recordClick(created.id, { ...none, ...fields }, { occurredAt: new Date(at) });
    await click('2026-12-17T09:15:00Z', { country: 'GB', referrerHost: 'news.example.org' });
    await click('2026-12-17T09:50:00Z', { country: 'JP', browser: 'Firefox', device: 'mobile' });
    await click('2026-12-12T12:00:00Z', { country: 'GB' });
    return created;
  }

  const problemOf = (response: LightMyRequestResponse, status: number) =>
    expectContract(response, status, problemSchema);

  it('answers exactly the public members, with no referrer, technology or id', async () => {
    const created = await seeded();
    const response = await get(`/${created.keyword}`);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = expectContract(response, 200, publicLinkStatsSchema);
    const raw = response.json<Record<string, Record<string, unknown>>>();
    expect(Object.keys(raw).sort()).toEqual(PUBLIC_KEYS.top);
    expect(Object.keys(raw['link'] ?? {}).sort()).toEqual(PUBLIC_KEYS.link);
    expect(Object.keys(raw['summary'] ?? {}).sort()).toEqual(PUBLIC_KEYS.summary);
    expect(Object.keys(raw['countries'] ?? {}).sort()).toEqual(PUBLIC_KEYS.countries);
    expect(body.link).toEqual({
      keyword: created.keyword,
      shortUrl: `http://localhost:3000/${created.keyword}`,
      url: created.url,
      title: created.title,
      createdAt: '2026-12-10T08:00:00.000Z',
    });
    expect(body.total).toBe(3);
    expect(body.range).toEqual({ from: '2026-11-18', to: '2026-12-17', granularity: 'day' });
    expect(body.series).toHaveLength(30);
    expect(body.summary.ranges['24h'].hits).toBe(2);
    expect(body.countries).toEqual({
      items: [
        { code: 'GB', name: 'United Kingdom', count: 2 },
        { code: 'JP', name: 'Japan', count: 1 },
      ],
      other: 0,
      unknown: 0,
    });
    for (const word of ['referrer', 'news.example.org', 'Firefox', 'browser', 'device', '"id"']) {
      expect(response.body).not.toContain(word);
    }
  });

  it('matches the admin answer in every shared figure', async () => {
    const created = await seeded();
    const admin = expectContract(
      await main.app.inject({
        method: 'GET',
        url: `/api/v1/links/${created.id}/stats`,
        headers: await bearerFor(db, userId),
      }),
      200,
      linkStatsSchema,
    );
    const body = expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema);
    const link = { ...admin.link, id: undefined };
    delete link.id;
    expect(body).toEqual({
      link,
      timezone: admin.timezone,
      range: admin.range,
      total: admin.total,
      series: admin.series,
      last24Hours: admin.last24Hours,
      summary: admin.summary,
      countries: admin.countries,
      breakdownFrom: admin.breakdownFrom,
    });
  });

  it('answers without a sign-in, whatever credential is sent, and sets no cookie', async () => {
    const created = await seeded();
    const bearer = await bearerFor(db, userId);
    for (const headers of [{}, bearer, { authorization: 'Bearer sf_bad' }, { cookie: 'x=y' }]) {
      const response = await main.app.inject({
        method: 'GET',
        url: `/api/v1/public/stats/${created.keyword}`,
        headers,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['set-cookie']).toBeUndefined();
    }
  });

  it('shows the stored title, or null', async () => {
    const created = await seeded();
    expect(
      expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema).link.title,
    ).toBe(created.title);
    await db.execute(sql`UPDATE links SET title = 'A stored title' WHERE id = ${created.id}`);
    clock = new Date(NOW.getTime() + 61_000);
    const body = expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema);
    expect(body.link.title).toBe('A stored title');
    await db.execute(sql`UPDATE links SET title = NULL WHERE id = ${created.id}`);
    clock = new Date(NOW.getTime() + 130_000);
    expect(
      expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema).link.title,
    ).toBeNull();
  });

  describe('the refusals', () => {
    it('answers 404 with one text for each cause', async () => {
      const created = await seeded();
      const off = await build({ PUBLIC_STATS: 'false' });
      const causes = [
        await get('/nobody-here'),
        await get(`/${created.keyword}%2Ball`),
        await get('/admin'),
        await get('/a.b'),
        await get(`/${'a'.repeat(100)}`),
        await get(`/${created.keyword}`, off),
      ];
      for (const response of causes) {
        const body = problemOf(response, 404);
        expect(body.detail ?? body.title).toBe(NOT_FOUND);
      }
      const details = new Set(causes.map((response) => response.json<{ detail: string }>().detail));
      expect(details.size).toBe(1);
      expect(
        (await get(`/${created.keyword}+all`)).statusCode,
        'a plus sign is not a keyword',
      ).toBe(404);
    });

    it('leaves a keyword over 100 characters to the router, which refuses the parameter', async () => {
      // Fastify's default parameter limit: the same answer as `GET /links/<101 characters>`.
      problemOf(await get(`/${'a'.repeat(101)}`), 400);
    });

    it('answers 400 for each bad range, naming the field', async () => {
      const created = await seeded();
      const cases: [string, string][] = [
        ['from=bad', 'query.from'],
        ['to=2026-02-30', 'query.to'],
        ['granularity=year', 'query.granularity'],
        ['to=2026-12-18', 'query.to'],
        ['from=2026-12-10&to=2026-12-01', 'query.to'],
        ['from=2020-01-01', 'query.from'],
      ];
      for (const [query, field] of cases) {
        const body = problemOf(await get(`/${created.keyword}?${query}`), 400);
        expect(JSON.stringify(body), query).toContain(field);
      }
      expect(reads).toBe(0);
    });

    it('checks the schema, then the switch, then the keyword, then the range', async () => {
      const created = await seeded();
      const off = await build({ PUBLIC_STATS: 'false' });
      expect((await get(`/${created.keyword}?nope=1`, off)).statusCode).toBe(400);
      expect((await get(`/${created.keyword}?to=bad`, off)).statusCode).toBe(404);
      expect((await get('/admin?to=bad')).statusCode).toBe(404);
      expect((await get('/nobody-here?to=bad')).statusCode).toBe(400);
      expect((await get(`/${created.keyword}?nope=1`)).statusCode).toBe(400);
    });
  });

  describe('the rate limit', () => {
    it('lets 120 calls pass, refuses the 121st with Retry-After, and not other addresses', async () => {
      const created = await seeded();
      const limited = await build({ PUBLIC_STATS: 'true' });
      const address = '203.0.113.50';
      for (let i = 0; i < 120; i++) {
        const response = await get(`/${created.keyword}`, limited, address);
        if (response.statusCode !== 200) throw new Error(`call ${i + 1}: ${response.statusCode}`);
      }
      const blocked = await get(`/${created.keyword}`, limited, address);
      problemOf(blocked, 429);
      expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
      expect((await get(`/${created.keyword}`, limited, '203.0.113.51')).statusCode).toBe(200);
    });
  });

  describe('what it never does', () => {
    it('writes nothing and makes no outbound call', async () => {
      const created = await seeded();
      const count = async () =>
        (
          await db.execute<{ n: string }>(sql`
            SELECT ((SELECT count(*) FROM links) + (SELECT count(*) FROM click_events)
                  + (SELECT count(*) FROM click_daily) + (SELECT coalesce(sum(click_count), 0) FROM links))::text AS n`)
        ).rows[0]?.n;
      const before = await count();
      const outbound = [
        vi.spyOn(http, 'request'),
        vi.spyOn(https, 'request'),
        vi.spyOn(globalThis, 'fetch'),
      ];
      expect((await get(`/${created.keyword}`)).statusCode).toBe(200);
      expect((await get('/nobody-here')).statusCode).toBe(404);
      expect(await count()).toBe(before);
      for (const spy of outbound) expect(spy).not.toHaveBeenCalled();
    });

    it('puts no client address or user agent in the answer', async () => {
      const created = await seeded();
      const agent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36';
      for (let i = 0; i < 2; i++) {
        const click = await clickFrom(main.app, created.keyword, {
          remoteAddress: FIXTURE_ADDRESSES.gb,
          userAgent: agent,
          referrer: 'https://news.example.org/secret/path?token=1',
        });
        expect(click.statusCode).toBe(302);
      }
      await main.redirect.clicksIdle();
      const response = await get(`/${created.keyword}`);
      expect(response.statusCode).toBe(200);
      for (const secret of [FIXTURE_ADDRESSES.gb, 'Mozilla', 'secret/path', 'token=1']) {
        expect(response.body).not.toContain(secret);
      }
    });
  });

  describe('the cache', () => {
    it('runs no query for an identical call within 60 s, and one for another range', async () => {
      const created = await seeded();
      const first = await get(`/${created.keyword}`);
      expect(reads).toBe(1);
      const second = await get(`/${created.keyword}`);
      expect(reads).toBe(1);
      expect(second.body).toBe(first.body);
      // Written out with its defaults, the same query is the same entry.
      await get(`/${created.keyword}?from=2026-11-18&to=2026-12-17&granularity=day`);
      expect(reads).toBe(1);
      await get(`/${created.keyword}?granularity=week`);
      expect(reads).toBe(2);
      await get(`/${created.keyword}?from=2026-12-01`);
      expect(reads).toBe(3);
    });

    it('reads again after 60 s and shows new clicks', async () => {
      const created = await seeded();
      expect(
        expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema).total,
      ).toBe(3);
      await main.stats.recordClick(created.id, none, { occurredAt: NOW });
      expect(
        expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema).total,
      ).toBe(3);
      clock = new Date(NOW.getTime() + 60_000);
      expect(
        expectContract(await get(`/${created.keyword}`), 200, publicLinkStatsSchema).total,
      ).toBe(4);
    });

    it('does not keep an unknown keyword and runs no read for a kept answer', async () => {
      const created = await seeded();
      await get('/later-link');
      expect(reads).toBe(1);
      await get('/later-link');
      expect(reads).toBe(2);
      await get(`/${created.keyword}`);
      expect(reads).toBe(3);
      await get(`/${created.keyword}`);
      expect(reads).toBe(3);
    });
  });

  describe('the OpenAPI document', () => {
    it('lists the route as public, under the stats tag, with the PublicLinkStats component', async () => {
      const response = await main.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      expect((await validate(JSON.parse(response.body) as never)).valid).toBe(true);
      const document = response.json<{
        paths: Record<
          string,
          Record<string, { tags?: string[]; security?: unknown; parameters?: { name: string }[] }>
        >;
        components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
      }>();
      const operation = document.paths['/public/stats/{keyword}']?.['get'];
      expect(operation?.tags).toEqual(['stats']);
      expect(operation?.security).toEqual([]);
      expect(operation?.parameters?.map((parameter) => parameter.name).sort()).toEqual([
        'from',
        'granularity',
        'keyword',
        'to',
      ]);
      const component = document.components.schemas['PublicLinkStats'];
      expect(Object.keys(component?.properties ?? {}).sort()).toEqual(PUBLIC_KEYS.top);
    });
  });
});
