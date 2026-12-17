import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { validate } from '@readme/openapi-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { linkPageSchema } from '../../shared/links.js';
import { problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { createTestUser, fakePasswords, signIn } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { expectContract } from '../test/contract.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { linksApp } from '../test/links.js';
import { getLinkTotals, getLinksWithSameUrl, parseListQuery } from './index.js';
import { listLinks, pageSelect } from './list.js';
import { links } from './schema.js';

interface Seed {
  keyword: string;
  url?: string;
  title?: string | null;
  clicks?: number;
  createdAt?: string;
  createdBy?: string | null;
}

describe.skipIf(skipWithoutDatabase)('GET /api/v1/links against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let userId: string;
  let username: string;
  let seen: string[] = [];
  const passwords = fakePasswords();
  const config = testConfig({ SITE_TIMEZONE: 'Europe/Berlin' });

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    const built = await linksApp(db, config);
    app = built.app;
    // Sign-in is limited per address, so the user signs in once for all tests.
    const created = await createTestUser(db, { passwords });
    userId = created.id;
    username = created.username;
    cookie = await signIn(app, created.username, created.password);
  });
  afterAll(async () => {
    await app.close();
    await testDb.drop();
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    seen = [];
  });

  async function seed(...rows: Seed[]): Promise<void> {
    for (const row of rows) {
      const url = row.url ?? `https://example.test/${row.keyword}`;
      const createdAt = new Date(row.createdAt ?? '2026-06-01T12:00:00Z');
      await db.insert(links).values({
        keyword: row.keyword,
        url,
        urlNormalized: url,
        title: row.title === undefined ? null : row.title,
        clickCount: row.clicks ?? 0,
        createdAt,
        updatedAt: createdAt,
        createdBy: row.createdBy === undefined ? userId : row.createdBy,
      });
    }
  }

  const get = (query = '') =>
    app.inject({ method: 'GET', url: `/api/v1/links${query}`, headers: { cookie } });

  async function keywords(query = ''): Promise<string[]> {
    const page = expectContract(await get(query), 200, linkPageSchema);
    seen = page.items.map((item) => item.keyword);
    return seen;
  }

  const q = (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`;

  describe('search', () => {
    beforeEach(async () => {
      await seed(
        { keyword: 'docs', url: 'https://example.test/guide', title: 'Manual' },
        { keyword: 'abc', url: 'https://other.test/page', title: 'The DOCS home' },
        { keyword: 'ueber', url: 'https://other.test/x', title: 'Über uns' },
        { keyword: 'pct', url: 'https://other.test/p', title: '50%_off today' },
        { keyword: 'amp', url: 'https://other.test/?a&b', title: null },
        { keyword: 'plain', url: 'https://other.test/http://x', title: 'Plain' },
        { keyword: 'under', url: 'https://other.test/u', title: '50xoff' },
      );
    });

    it('matches anywhere in the chosen field without regard to case', async () => {
      expect((await keywords(q({ q: 'DOC', field: 'keyword' }))).sort()).toEqual(['docs']);
      expect((await keywords(q({ q: 'GUIDE', field: 'url' }))).sort()).toEqual(['docs']);
      expect((await keywords(q({ q: 'doCS h', field: 'title' }))).sort()).toEqual(['abc']);
    });

    it('searches keyword, URL and title with all, and with no field given', async () => {
      expect((await keywords(q({ q: 'docs' }))).sort()).toEqual(['abc', 'docs']);
      expect((await keywords(q({ q: 'docs', field: 'all' }))).sort()).toEqual(['abc', 'docs']);
      expect(await keywords(q({ q: 'guide', field: 'keyword' }))).toEqual([]);
    });

    it('ignores case for non-ASCII letters', async () => {
      expect(await keywords(q({ q: 'über', field: 'title' }))).toEqual(['ueber']);
      expect(await keywords(q({ q: 'ÜBER', field: 'title' }))).toEqual(['ueber']);
    });

    it('treats * as a wildcard', async () => {
      expect(await keywords(q({ q: 'gu*de', field: 'url' }))).toEqual(['docs']);
      expect(await keywords(q({ q: 'a***c', field: 'keyword' }))).toEqual(['abc']);
      expect(await keywords(q({ q: 'ZZZ*', field: 'keyword' }))).toEqual([]);
    });

    it('treats % and _ as literal text', async () => {
      expect(await keywords(q({ q: '50%_off', field: 'title' }))).toEqual(['pct']);
      expect(await keywords(q({ q: '50_off', field: 'title' }))).toEqual([]);
      expect(await keywords(q({ q: '%', field: 'title' }))).toEqual(['pct']);
      expect(await keywords(q({ q: 'p_ct', field: 'keyword' }))).toEqual([]);
    });

    it('matches a backslash literally', async () => {
      await seed({ keyword: 'bs', title: 'a\\b' });
      expect(await keywords(q({ q: 'a\\b', field: 'title' }))).toEqual(['bs']);
    });

    it('matches a text such as a&b or http://x as typed', async () => {
      expect(await keywords(q({ q: 'a&b' }))).toEqual(['amp']);
      expect(await keywords(q({ q: 'http://x' }))).toEqual(['plain']);
      expect(await keywords(`?q=${encodeURIComponent('a&b')}&field=url`)).toEqual(['amp']);
    });

    it('does not trim the text', async () => {
      expect(await keywords(q({ q: ' Manual', field: 'title' }))).toEqual([]);
      expect(await keywords(q({ q: 'Manual', field: 'title' }))).toEqual(['docs']);
    });

    it('treats an empty q as no search', async () => {
      expect(await keywords(q({ q: '' }))).toHaveLength(7);
    });

    it('refuses more than 10 wildcards and runs no SQL', async () => {
      const response = await get(q({ q: 'a*'.repeat(11) }));
      expect(response.statusCode).toBe(400);
      expect(expectContract(response, 400, problemSchema).errors?.map((e) => e.field)).toEqual([
        'query.q',
      ]);
      expect((await keywords(q({ q: 'a***b', field: 'keyword' }))).sort()).toEqual(['abc']);
    });
  });

  describe('click filter', () => {
    beforeEach(async () => {
      await seed(
        { keyword: 'zero', clicks: 0 },
        { keyword: 'five', clicks: 5 },
        { keyword: 'nine', clicks: 9 },
      );
    });

    it('filters greater than and less than, exclusive', async () => {
      expect((await keywords(q({ clicksOp: 'gt', clicks: '5' }))).sort()).toEqual(['nine']);
      expect((await keywords(q({ clicksOp: 'lt', clicks: '5' }))).sort()).toEqual(['zero']);
      expect((await keywords(q({ clicksOp: 'gt', clicks: '0' }))).sort()).toEqual(['five', 'nine']);
      expect(await keywords(q({ clicksOp: 'lt', clicks: '0' }))).toEqual([]);
    });

    it('turns the filter off for an empty value', async () => {
      expect(await keywords(q({ clicksOp: 'gt', clicks: '' }))).toHaveLength(3);
      expect(await keywords(q({ clicksOp: '', clicks: '' }))).toHaveLength(3);
    });

    it.each(['abc', '-1', '1.5', '99999999999'])(
      'answers 400 on query.clicks for %s',
      async (v) => {
        const body = expectContract(
          await get(q({ clicksOp: 'gt', clicks: v })),
          400,
          problemSchema,
        );
        expect(body.errors?.map((e) => e.field)).toEqual(['query.clicks']);
      },
    );

    it('answers 400 on query.clicksOp for a number without an operator', async () => {
      const body = expectContract(await get(q({ clicks: '3' })), 400, problemSchema);
      expect(body.errors?.map((e) => e.field)).toEqual(['query.clicksOp']);
    });
  });

  describe('date filter in Europe/Berlin', () => {
    // 23:59:59 on 15 January and 00:00:00 on 16 January, local time (UTC+1).
    beforeEach(async () => {
      await seed(
        { keyword: 'before-edge', createdAt: '2026-01-15T22:59:59Z' },
        { keyword: 'day-start', createdAt: '2026-01-15T23:00:00Z' },
        { keyword: 'day-end', createdAt: '2026-01-16T22:59:59Z' },
        { keyword: 'next-day', createdAt: '2026-01-16T23:00:00Z' },
        // Summer: 00:00 local on 15 July is 22:00 UTC the day before.
        { keyword: 'summer-start', createdAt: '2026-07-14T22:00:00Z' },
        { keyword: 'summer-before', createdAt: '2026-07-14T21:59:59Z' },
      );
    });

    it('excludes the chosen day with before', async () => {
      expect((await keywords(q({ dateOp: 'before', dateFrom: '2026-01-16' }))).sort()).toEqual([
        'before-edge',
      ]);
    });

    it('includes the chosen day with after', async () => {
      expect(
        (await keywords(q({ dateOp: 'after', dateFrom: '2026-01-16', sort: 'keyword' }))).sort(),
      ).toEqual(['day-end', 'day-start', 'next-day', 'summer-before', 'summer-start']);
      expect(
        (await keywords(q({ dateOp: 'after', dateFrom: '2026-07-15', sort: 'keyword' }))).sort(),
      ).toEqual(['summer-start']);
    });

    it('includes both days with between', async () => {
      expect(
        (
          await keywords(q({ dateOp: 'between', dateFrom: '2026-01-16', dateTo: '2026-01-16' }))
        ).sort(),
      ).toEqual(['day-end', 'day-start']);
      expect(
        (
          await keywords(q({ dateOp: 'between', dateFrom: '2026-01-15', dateTo: '2026-01-16' }))
        ).sort(),
      ).toEqual(['before-edge', 'day-end', 'day-start']);
    });

    it('reads a day in the site time zone for a day with a daylight-saving change', async () => {
      await seed(
        // 2026-03-29 is 23 hours long: it starts 2026-03-28T23:00Z and ends 2026-03-29T22:00Z.
        { keyword: 'dst-in', createdAt: '2026-03-29T21:59:59Z' },
        { keyword: 'dst-out', createdAt: '2026-03-29T22:00:00Z' },
      );
      expect(
        await keywords(q({ dateOp: 'between', dateFrom: '2026-03-29', dateTo: '2026-03-29' })),
      ).toEqual(['dst-in']);
    });

    it('accepts the last day of the supported range', async () => {
      expect(
        await keywords(q({ dateOp: 'between', dateFrom: '9999-12-30', dateTo: '9999-12-31' })),
      ).toEqual([]);
      expect(await keywords(q({ dateOp: 'after', dateFrom: '9999-12-31' }))).toEqual([]);
    });

    it.each([
      [{ dateOp: 'before', dateFrom: '2026-02-30' }, 'query.dateFrom'],
      [{ dateOp: 'before', dateFrom: '16.01.2026' }, 'query.dateFrom'],
      [{ dateOp: 'before' }, 'query.dateFrom'],
      [{ dateOp: 'between', dateFrom: '2026-01-01' }, 'query.dateTo'],
      [{ dateOp: 'between', dateFrom: '2026-01-02', dateTo: '2026-01-01' }, 'query.dateTo'],
      [{ dateFrom: '2026-01-01' }, 'query.dateOp'],
      [{ dateOp: 'during', dateFrom: '2026-01-01' }, 'query.dateOp'],
    ])('answers 400 for %j', async (params, field) => {
      const body = expectContract(await get(q(params)), 400, problemSchema);
      expect(body.errors?.map((e) => e.field)).toEqual([field]);
    });
  });

  describe('combined filters', () => {
    it('returns only rows that match the search over all and a click filter', async () => {
      await seed(
        { keyword: 'docs-a', clicks: 10 },
        { keyword: 'docs-b', clicks: 1 },
        { keyword: 'other', url: 'https://example.test/zzz', clicks: 10 },
        { keyword: 'x', title: 'docs title', clicks: 10 },
      );
      expect(
        (await keywords(q({ q: 'docs', field: 'all', clicksOp: 'gt', clicks: '5' }))).sort(),
      ).toEqual(['docs-a', 'x']);
    });

    it('returns only rows that match the search over all and a date filter', async () => {
      await seed(
        { keyword: 'docs-old', createdAt: '2026-01-01T12:00:00Z' },
        { keyword: 'docs-new', createdAt: '2026-05-01T12:00:00Z' },
        {
          keyword: 'other-new',
          url: 'https://example.test/zzz',
          createdAt: '2026-05-01T12:00:00Z',
        },
      );
      expect(await keywords(q({ q: 'docs', dateOp: 'after', dateFrom: '2026-03-01' }))).toEqual([
        'docs-new',
      ]);
    });

    it('applies the click, date and search filters together', async () => {
      await seed(
        { keyword: 'hit', clicks: 7, createdAt: '2026-05-01T12:00:00Z' },
        { keyword: 'hit-few', clicks: 1, createdAt: '2026-05-01T12:00:00Z' },
        { keyword: 'hit-old', clicks: 7, createdAt: '2026-01-01T12:00:00Z' },
      );
      expect(
        await keywords(
          q({
            q: 'hit',
            field: 'keyword',
            clicksOp: 'gt',
            clicks: '5',
            dateOp: 'between',
            dateFrom: '2026-04-01',
            dateTo: '2026-05-31',
          }),
        ),
      ).toEqual(['hit']);
    });
  });

  describe('sorting', () => {
    beforeEach(async () => {
      await seed(
        {
          keyword: 'beta-2',
          url: 'https://c.test/',
          title: 'zulu',
          clicks: 3,
          createdAt: '2026-03-01T00:00:00Z',
        },
        {
          keyword: 'alpha-1',
          url: 'https://b.test/',
          title: null,
          clicks: 9,
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          keyword: 'gamma-3',
          url: 'https://a.test/',
          title: 'mike',
          clicks: 3,
          createdAt: '2026-02-01T00:00:00Z',
        },
      );
    });

    it('sorts by creation date, newest first by default', async () => {
      expect(await keywords()).toEqual(['beta-2', 'gamma-3', 'alpha-1']);
      expect(await keywords('?sort=createdAt')).toEqual(['beta-2', 'gamma-3', 'alpha-1']);
      expect(await keywords('?sort=createdAt&order=asc')).toEqual(['alpha-1', 'gamma-3', 'beta-2']);
    });

    it('sorts by keyword, ascending by default', async () => {
      expect(await keywords('?sort=keyword')).toEqual(['alpha-1', 'beta-2', 'gamma-3']);
      expect(await keywords('?sort=keyword&order=desc')).toEqual(['gamma-3', 'beta-2', 'alpha-1']);
    });

    it('sorts by URL', async () => {
      expect(await keywords('?sort=url')).toEqual(['gamma-3', 'alpha-1', 'beta-2']);
      expect(await keywords('?sort=url&order=desc')).toEqual(['beta-2', 'alpha-1', 'gamma-3']);
    });

    it('sorts by the title the table shows, the URL when there is none', async () => {
      // alpha-1 has no title, so it sorts as https://b.test/.
      expect(await keywords('?sort=title')).toEqual(['alpha-1', 'gamma-3', 'beta-2']);
      expect(await keywords('?sort=title&order=desc')).toEqual(['beta-2', 'gamma-3', 'alpha-1']);
    });

    it('sorts by clicks, most first by default, ties by id descending', async () => {
      // beta-2 was inserted before gamma-3, so gamma-3 has the higher id.
      expect(await keywords('?sort=clicks')).toEqual(['alpha-1', 'gamma-3', 'beta-2']);
      expect(await keywords('?sort=clicks&order=asc')).toEqual(['gamma-3', 'beta-2', 'alpha-1']);
    });

    it('breaks ties by id descending and so pages stably', async () => {
      await db.execute(sql`DELETE FROM links`);
      const rows: Seed[] = [];
      for (let n = 1; n <= 7; n++) rows.push({ keyword: `tie-${n}`, clicks: 4 });
      await seed(...rows);
      const all = await keywords('?sort=clicks&pageSize=100');
      expect(all).toEqual(['tie-7', 'tie-6', 'tie-5', 'tie-4', 'tie-3', 'tie-2', 'tie-1']);
      const paged: string[] = [];
      for (const page of [1, 2, 3, 4]) {
        paged.push(...(await keywords(`?sort=clicks&pageSize=2&page=${page}`)));
      }
      expect(paged).toEqual(all);
    });

    it.each([
      '?sort=password',
      '?sort=click_count',
      '?sort=keyword;DROP TABLE links',
      '?order=up',
      '?sort=createdAt&order=ASC',
      '?field=body',
    ])('answers 400 for %s', async (query) => {
      expectContract(await get(query), 400, problemSchema);
      expect(await db.execute(sql`SELECT count(*) AS n FROM links`)).toBeDefined();
    });
  });

  describe('paging', () => {
    beforeEach(async () => {
      const rows: Seed[] = [];
      for (let n = 1; n <= 30; n++) rows.push({ keyword: `k-${String(n).padStart(2, '0')}` });
      await seed(...rows);
    });

    it('defaults to page 1 of 25', async () => {
      const page = expectContract(await get(), 200, linkPageSchema);
      expect(page).toMatchObject({ page: 1, pageSize: 25, totalItems: 30, totalPages: 2 });
      expect(page.items).toHaveLength(25);
    });

    it('answers the rest on the last page', async () => {
      const page = expectContract(await get('?page=2'), 200, linkPageSchema);
      expect(page.items).toHaveLength(5);
    });

    it('answers a page past the end with 200 and no items', async () => {
      const page = expectContract(await get('?page=99'), 200, linkPageSchema);
      expect(page.items).toEqual([]);
      expect(page.totalItems).toBe(30);
    });

    it('answers an empty set with totalPages 0', async () => {
      const page = expectContract(await get('?q=nothing-matches'), 200, linkPageSchema);
      expect(page).toMatchObject({ items: [], totalItems: 0, totalPages: 0 });
    });

    it('accepts page sizes 1 and 100', async () => {
      expect(await keywords('?pageSize=1')).toHaveLength(1);
      expect(await keywords('?pageSize=100')).toHaveLength(30);
    });

    it.each([
      '?page=0',
      '?page=',
      '?page=-1',
      '?page=x',
      '?pageSize=0',
      '?pageSize=101',
      '?pageSize=',
    ])('answers 400 for %s', async (query) => {
      expectContract(await get(query), 400, problemSchema);
    });

    it('answers 400 for an unknown or repeated parameter', async () => {
      expectContract(await get('?unknown=1'), 400, problemSchema);
      expectContract(await get('?q=a&q=b'), 400, problemSchema);
      expectContract(await get(`?q=${'a'.repeat(201)}`), 400, problemSchema);
    });
  });

  describe('the answer', () => {
    it('has the link object, the creator and no IP address', async () => {
      await seed({ keyword: 'one', title: 'One' }, { keyword: 'orphan', createdBy: null });
      const response = await get('?sort=keyword');
      const page = expectContract(response, 200, linkPageSchema);
      const [one, orphan] = [page.items[0], page.items[1]];
      expect(orphan?.keyword).toBe('orphan');
      expect(orphan?.createdBy).toBeNull();
      expect(one).toMatchObject({
        keyword: 'one',
        title: 'One',
        shortUrl: `${config.publicUrl}/one`,
        createdBy: { id: userId, username },
      });
      expect(response.body).not.toMatch(/\bip\b/i);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('summary', () => {
    it('counts all links and clicks whatever the filters, and the matching clicks', async () => {
      await seed(
        { keyword: 'a', clicks: 2 },
        { keyword: 'b', clicks: 3 },
        { keyword: 'c', clicks: 5 },
      );
      const all = expectContract(await get(), 200, linkPageSchema);
      expect(all.summary).toEqual({ allLinks: 3, allClicks: 10, matchedClicks: 10 });
      const some = expectContract(await get('?q=b&field=keyword'), 200, linkPageSchema);
      expect(some.summary).toEqual({ allLinks: 3, allClicks: 10, matchedClicks: 3 });
      const none = expectContract(await get('?q=zzz'), 200, linkPageSchema);
      expect(none.summary).toEqual({ allLinks: 3, allClicks: 10, matchedClicks: 0 });
      const paged = expectContract(await get('?pageSize=1&page=3'), 200, linkPageSchema);
      expect(paged.summary.matchedClicks).toBe(10);
    });

    it('equals getLinkTotals() and follows a change of click_count', async () => {
      await seed({ keyword: 'a', clicks: 2 }, { keyword: 'b', clicks: 3 });
      const first = expectContract(await get(), 200, linkPageSchema);
      expect(await getLinkTotals(db)).toEqual({ links: 2, clicks: 5 });
      expect(first.summary).toMatchObject({ allLinks: 2, allClicks: 5 });
      await db.execute(sql`UPDATE links SET click_count = 100 WHERE keyword = 'a'`);
      const second = expectContract(await get('?q=b&field=keyword'), 200, linkPageSchema);
      const totals = await getLinkTotals(db);
      expect(totals).toEqual({ links: 2, clicks: 103 });
      expect(second.summary).toEqual({
        allLinks: totals.links,
        allClicks: totals.clicks,
        matchedClicks: 3,
      });
    });

    it('answers zeros with no links', async () => {
      expect(await getLinkTotals(db)).toEqual({ links: 0, clicks: 0 });
      const page = expectContract(await get(), 200, linkPageSchema);
      expect(page.summary).toEqual({ allLinks: 0, allClicks: 0, matchedClicks: 0 });
    });

    it('reads the page and its totals from one snapshot', async () => {
      await seed({ keyword: 'a', clicks: 1 });
      try {
        // A link inserted by another connection while the list runs is not seen by it.
        const query = parseListQuery({ page: 1, pageSize: 25 });
        let inserted = false;
        const result = await listLinks(
          {
            db,
            siteTimezone: 'UTC',
            inTransaction: async (tx) => {
              await tx.execute(sql`SELECT 1`);
              await seedOutside();
              inserted = true;
            },
          },
          query,
        );
        expect(inserted).toBe(true);
        expect(result.totalItems).toBe(1);
        expect(result.summary.allLinks).toBe(1);
        expect(result.items).toHaveLength(1);
      } finally {
        await db.execute(sql`DELETE FROM links WHERE keyword = 'late'`);
      }
    });

    async function seedOutside(): Promise<void> {
      await testDb.database.pool.query(
        `INSERT INTO links (keyword, url, url_normalized, created_at, updated_at)
         VALUES ('late', 'https://late.test/', 'https://late.test/', now(), now())`,
      );
    }
  });

  describe('the transaction', () => {
    it('is read-only, repeatable read and limited to 5 seconds', async () => {
      await seed({ keyword: 'a' });
      const seenSettings: Record<string, string> = {};
      await listLinks(
        {
          db,
          siteTimezone: 'UTC',
          inTransaction: async (tx) => {
            const result = await tx.execute(
              sql`SELECT current_setting('statement_timeout') AS timeout,
                         current_setting('transaction_read_only') AS read_only,
                         current_setting('transaction_isolation') AS isolation`,
            );
            Object.assign(seenSettings, result.rows[0]);
          },
        },
        parseListQuery({ page: 1, pageSize: 25 }),
      );
      expect(seenSettings).toEqual({
        timeout: '5s',
        read_only: 'on',
        isolation: 'repeatable read',
      });
    });

    it('leaves the pool default timeout on the pooled connection', async () => {
      await get();
      const result = await db.execute(sql`SELECT current_setting('statement_timeout') AS timeout`);
      // The pool gives every connection 5 s; the list's own SET LOCAL ended with its transaction.
      expect(result.rows[0]?.['timeout']).toBe('5s');
    });
  });

  describe('the OpenAPI document', () => {
    it('is valid and lists GET /links with its parameters and the LinkPage answer', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      const document = response.json<{
        paths: Record<
          string,
          Record<string, { tags?: string[]; parameters?: { name: string; in: string }[] }>
        >;
        components: { schemas: Record<string, unknown> };
      }>();
      const result = await validate(JSON.parse(response.body) as never);
      expect(result.valid).toBe(true);
      const operation = document.paths['/links']?.['get'];
      expect(operation?.tags).toEqual(['links']);
      expect(operation?.parameters?.map((p) => p.name).sort()).toEqual(
        [
          'clicks',
          'clicksOp',
          'dateFrom',
          'dateOp',
          'dateTo',
          'field',
          'order',
          'page',
          'pageSize',
          'q',
          'sort',
        ].sort(),
      );
      expect(Object.keys(document.components.schemas)).toEqual(
        expect.arrayContaining(['Link', 'LinkPage']),
      );
    });
  });

  describe('the list is a read', () => {
    it('changes no row', async () => {
      await seed({ keyword: 'a', clicks: 4 });
      const before = await db.execute(sql`SELECT count(*) AS n, max(updated_at) AS u FROM links`);
      await get('?q=a');
      const after = await db.execute(sql`SELECT count(*) AS n, max(updated_at) AS u FROM links`);
      expect(after.rows).toEqual(before.rows);
    });
  });

  describe('getLinksWithSameUrl', () => {
    it('returns the links with the same normalised URL, itself included, by id', async () => {
      const same = 'https://same.test/a';
      await seed(
        { keyword: 'one', url: same },
        { keyword: 'other', url: 'https://different.test/' },
        { keyword: 'two', url: same },
      );
      const [two] = (await db.execute(sql`SELECT id FROM links WHERE keyword = 'two'`)).rows as {
        id: number;
      }[];
      const found = await getLinksWithSameUrl(db, Number(two?.id));
      expect(found.map((row) => row.keyword)).toEqual(['one', 'two']);
      expect(Object.keys(found[0] ?? {}).sort()).toEqual(['id', 'keyword']);
    });

    it('answers [] for an unknown id and a lone link', async () => {
      await seed({ keyword: 'lone' });
      expect(await getLinksWithSameUrl(db, 987654321)).toEqual([]);
      const rows = (await db.execute(sql`SELECT id FROM links`)).rows as { id: number }[];
      expect(await getLinksWithSameUrl(db, Number(rows[0]?.id))).toHaveLength(1);
    });
  });

  describe('indexes', () => {
    // EXPLAINs the statement that listLinks builds for the page, with its own parameters.
    async function explain(query: string): Promise<string> {
      const built = pageSelect(db, parseListQuery(parseQuery(query)), 'UTC').toSQL();
      const client = await testDb.database.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL enable_seqscan = off');
        const result = await client.query<Record<string, string>>(
          `EXPLAIN ${built.sql}`,
          built.params,
        );
        return result.rows.map((row) => String(Object.values(row)[0])).join('\n');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    const parseQuery = (query: string) => {
      const params = new URLSearchParams(query);
      return {
        page: 1,
        pageSize: 25,
        ...Object.fromEntries(params.entries()),
      };
    };

    it('serves the default order from links_created_at_idx', async () => {
      await seed(
        ...Array.from({ length: 50 }, (_, n) => ({
          keyword: `ix-${n}`,
          createdAt: new Date(Date.UTC(2026, 0, 1 + n)).toISOString(),
        })),
      );
      await db.execute(sql`ANALYZE links`);
      expect(await explain('')).toContain('links_created_at_idx');
    });

    it('serves the clicks order from links_click_count_idx', async () => {
      await seed(...Array.from({ length: 50 }, (_, n) => ({ keyword: `cx-${n}`, clicks: n })));
      await db.execute(sql`ANALYZE links`);
      expect(await explain('sort=clicks')).toContain('links_click_count_idx');
    });
  });

  describe('a statement over the limit', () => {
    it('answers 503', async () => {
      await seed({ keyword: 'a' });
      await expect(
        listLinks(
          {
            db,
            siteTimezone: 'UTC',
            inTransaction: async (tx) => {
              await tx.execute(sql`SET LOCAL statement_timeout = '50ms'`);
              await tx.execute(sql`SELECT pg_sleep(0.5)`);
            },
          },
          parseListQuery({ page: 1, pageSize: 25 }),
        ),
      ).rejects.toMatchObject({ slug: 'unavailable', status: 503 });
    });

    it('logs a warning with the request id and the SQLSTATE only', async () => {
      await seed({ keyword: 'a' });
      const captured = captureLogger();
      setLogger(captured.logger);
      try {
        await expect(
          listLinks(
            {
              db,
              siteTimezone: 'UTC',
              inTransaction: async (tx) => {
                await tx.execute(sql`SET LOCAL statement_timeout = '50ms'`);
                await tx.execute(sql`SELECT pg_sleep(0.5) /* secret-query-text */`);
              },
            },
            parseListQuery({ page: 1, pageSize: 25 }),
            { requestId: 'req-41' },
          ),
        ).rejects.toMatchObject({ status: 503 });
      } finally {
        setLogger(captureLogger().logger);
      }
      const warned = captured.lines.filter((line) => line['level'] === 40);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toMatchObject({ requestId: 'req-41', sqlstate: '57014' });
      expect(JSON.stringify(captured.lines)).not.toContain('secret-query-text');
      expect(JSON.stringify(captured.lines)).not.toContain('pg_sleep');
    });
  });
});
