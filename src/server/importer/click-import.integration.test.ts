import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { importDeps, runImportForTest, type ImportRun } from '../test/import.js';
import { createTestLink } from '../test/links.js';
import { expectNoTrace, fixtureCountries } from '../test/stats.js';
import {
  createYourlsFixture,
  describeEngines,
  FIXTURE_CLICK_VALUES,
  STANDARD_CLOCK,
  STANDARD_FIXTURE,
  type YourlsFixture,
} from '../test/yourls.js';
import { createLinks } from '../links/index.js';
import { runMigrations, setLogger, type Config } from '../operations/index.js';
import type { CountryLookup } from '../stats/index.js';
import type { ImportDeps } from './index.js';

type EventRow = {
  keyword: string;
  occurred_at: string;
  country: string | null;
  referrer_host: string | null;
  browser: string | null;
  os: string | null;
  device: string | null;
};
type DayRow = { keyword: string; day: string; count: number };
type TotalRow = { keyword: string; click_count: number; daily: number; events: number };

/** The number on the line that starts with `label`. */
function figure(report: string, label: string): number {
  const found = new RegExp(`^${label}\\s+([\\d,]+)`, 'm').exec(report);
  if (found?.[1] === undefined) throw new Error(`no line ${label}`);
  return Number(found[1].replaceAll(',', ''));
}

/** The YOURLS counters of the fixture, by keyword. */
const counters = new Map(STANDARD_FIXTURE.links.map((link) => [link.keyword, link.clicks ?? 0]));

for (const ddl of ['current', 'upgraded'] as const) {
  describeEngines(
    `the click import against the YOURLS fixture (${ddl} log table) on $name`,
    (engine) => {
      let testDb: TestDatabase;
      let fixture: YourlsFixture;
      let ownerName: string;
      let otherId: string;
      let countries: CountryLookup;
      const captured = captureLogger();

      const configOf = (extra: Record<string, string> = {}): Config =>
        testConfig({
          PUBLIC_URL: 'https://sho.rt',
          DATABASE_URL: testDb.url,
          SITE_TIMEZONE: 'Europe/Berlin',
          CLICK_RETENTION_DAYS: '180',
          ...extra,
        });
      const run = (
        args: string[] = [],
        options: {
          config?: Config;
          wrapStats?: (stats: ImportDeps['stats']) => ImportDeps['stats'];
        } = {},
      ): Promise<ImportRun> =>
        runImportForTest(
          ['--owner', ownerName, ...args],
          importDeps({
            db: testDb.database.db,
            config: options.config ?? configOf(),
            log: captured.logger,
            countries,
            now: () => new Date(STANDARD_CLOCK),
            ...(options.wrapStats === undefined ? {} : { wrapStats: options.wrapStats }),
          }),
          { YOURLS_MYSQL_URL: fixture.url, YOURLS_MYSQL_PASSWORD: fixture.password },
        );
      const db = () => testDb.database.db;
      const events = async (): Promise<EventRow[]> =>
        (
          await db().execute<EventRow>(sql`
            SELECT l.keyword,
                   to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS occurred_at,
                   e.country, e.referrer_host, e.browser, e.os, e.device
              FROM click_events e JOIN links l ON l.id = e.link_id
             ORDER BY l.keyword COLLATE "C", e.occurred_at`)
        ).rows;
      const days = async (): Promise<DayRow[]> =>
        (
          await db().execute<DayRow>(sql`
            SELECT l.keyword, to_char(d.day, 'YYYY-MM-DD') AS day, d.count::int AS count
              FROM click_daily d JOIN links l ON l.id = d.link_id
             ORDER BY l.keyword COLLATE "C", d.day`)
        ).rows;
      const daysOf = async (keyword: string): Promise<Record<string, number>> =>
        Object.fromEntries(
          (await days())
            .filter((row) => row.keyword === keyword)
            .map((row) => [row.day, row.count]),
        );
      const totals = async (): Promise<TotalRow[]> =>
        (
          await db().execute<TotalRow>(sql`
            SELECT l.keyword, l.click_count::int AS click_count,
                   COALESCE((SELECT sum(d.count) FROM click_daily d WHERE d.link_id = l.id), 0)::int AS daily,
                   (SELECT count(*) FROM click_events e WHERE e.link_id = l.id)::int AS events
              FROM links l WHERE l.keyword <> 'taken' ORDER BY l.keyword COLLATE "C"`)
        ).rows;
      const clickTables = async () => ({ events: await events(), days: await days() });

      beforeAll(async () => {
        testDb = await createTestDatabase();
        setLogger(captured.logger);
        await runMigrations(testDb.database.pool, { log: captured.logger });
        countries = fixtureCountries();
        ownerName = (await createTestUser(db(), { passwords: fakePasswords() })).username;
        otherId = (await createTestUser(db(), { passwords: fakePasswords() })).id;
        fixture = await createYourlsFixture(engine, { ...STANDARD_FIXTURE, ddl });
      });
      afterAll(async () => {
        await fixture?.drop();
        await testDb?.drop();
      });
      beforeEach(async () => {
        await db().execute(sql`TRUNCATE links RESTART IDENTITY CASCADE`);
        await createTestLink(
          createLinks({ db: db(), config: configOf(), ownAddresses: () => Promise.resolve([]) }),
          { id: otherId, username: 'other' },
          { keyword: 'taken', url: 'https://example.test/other-taken' },
        );
        captured.lines.length = 0;
      });

      it('makes a click inside retention one event with the coarse fields only, chosen country and referrer host', async () => {
        const result = await run();
        expect(result.code).toBe(0);
        expect(await events()).toEqual([
          // ABC: exactly at the cut-off, then later.
          {
            keyword: 'ABC',
            occurred_at: '2026-06-20 12:00:00',
            // ß is no country code: the address gives GB.
            country: 'GB',
            referrer_host: null,
            browser: 'Safari',
            os: 'iOS',
            device: 'mobile',
          },
          {
            keyword: 'ABC',
            occurred_at: '2026-12-02 10:00:00',
            // A stored lower-case code is kept, upper-cased.
            country: 'DE',
            // A referrer cut by YOURLS that no longer parses.
            referrer_host: null,
            browser: 'Firefox',
            os: 'Windows',
            device: 'desktop',
          },
          {
            keyword: 'ABC',
            occurred_at: '2026-12-02 10:00:01',
            // No stored code and no address.
            country: null,
            // DIRECT, in any case, is no referrer.
            referrer_host: null,
            browser: null,
            os: null,
            device: null,
          },
          {
            keyword: 'abc',
            occurred_at: '2026-12-01 10:00:00',
            // The stored code wins over the address (GB).
            country: 'DE',
            referrer_host: 'news.example.test',
            browser: 'Firefox',
            os: 'Windows',
            device: 'desktop',
          },
          {
            keyword: 'abc',
            occurred_at: '2026-12-01 10:00:01',
            // Empty stored code: derived from the address.
            country: 'JP',
            // direct
            referrer_host: null,
            browser: 'Safari',
            os: 'iOS',
            device: 'mobile',
          },
          {
            keyword: 'abc',
            occurred_at: '2026-12-01 10:00:02',
            // eu is a placeholder and the address is unknown: none.
            country: null,
            referrer_host: null,
            browser: 'Other',
            os: 'Other',
            device: 'bot',
          },
          {
            keyword: 'abc',
            occurred_at: '2026-12-01 10:00:03',
            // XX is a placeholder: derived from the address.
            country: 'GB',
            // An address as the referrer counts as direct.
            referrer_host: null,
            browser: 'Firefox',
            os: 'Windows',
            device: 'desktop',
          },
        ]);
        // click_events has the time and the five coarse fields, nothing else.
        const columns = await db().execute<{ column_name: string }>(sql`
          SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'click_events' ORDER BY column_name`);
        expect(columns.rows.map((row) => row.column_name)).toEqual([
          'browser',
          'country',
          'device',
          'id',
          'link_id',
          'occurred_at',
          'os',
          'referrer_host',
        ]);
      });

      it('puts a click before the cut-off only into click_daily, on its day in SITE_TIMEZONE', async () => {
        await run();
        // abc: 10:00 and 22:59:59 UTC are 1 January in Berlin, 23:00:00 UTC is 2 January; the
        // four events of 1 December count on their day too.
        expect(await daysOf('abc')).toEqual({
          '2026-01-01': 2,
          '2026-01-02': 1,
          '2026-12-01': 4,
        });
        // ABC: one second before the cut-off is a day only; at the cut-off it is an event.
        expect(await daysOf('ABC')).toEqual({
          '2026-01-02': 1,
          '2026-06-20': 2,
          '2026-12-02': 2,
        });
        expect(await daysOf('4f')).toEqual({ '2026-01-05': 2, '2026-01-06': 2 });
        // No event exists for an old click.
        const old = (await events()).filter((row) => row.occurred_at < '2026-06-20 12:00:00');
        expect(old).toEqual([]);
      });

      it.each([
        ['UTC', { '2026-01-05': 3, '2026-01-06': 1 }, { '2026-01-01': 3, '2026-12-01': 4 }],
        [
          'America/New_York',
          { '2026-01-04': 1, '2026-01-05': 3 },
          { '2026-01-01': 3, '2026-12-01': 4 },
        ],
        [
          'Asia/Tokyo',
          { '2026-01-05': 2, '2026-01-06': 2 },
          { '2026-01-01': 1, '2026-01-02': 2, '2026-12-01': 4 },
        ],
      ])('cuts the days around local midnight in %s', async (zone, fourF, abc) => {
        await run([], { config: configOf({ SITE_TIMEZONE: zone }) });
        expect(await daysOf('4f')).toEqual(fourF);
        expect(await daysOf('abc')).toEqual(abc);
      });

      it('keeps link totals equal to the YOURLS counters and the days at most the total', async () => {
        await run();
        for (const row of await totals()) {
          const counter = counters.get(row.keyword) ?? 0;
          // ABC has 5 logged clicks and a counter of 3: the total is raised to 5.
          expect(row.click_count, row.keyword).toBe(row.keyword === 'ABC' ? 5 : counter);
          expect(row.daily, row.keyword).toBeLessThanOrEqual(row.click_count);
        }
        const byKeyword = new Map((await totals()).map((row) => [row.keyword, row]));
        expect(byKeyword.get('abc')).toMatchObject({ click_count: 10, daily: 7, events: 4 });
        expect(byKeyword.get('ABC')).toMatchObject({ click_count: 5, daily: 5, events: 3 });
        // Clicks only in the total: no day, no event.
        expect(byKeyword.get('hello-world')).toMatchObject({ click_count: 5, daily: 0, events: 0 });
        expect(byKeyword.get('4f')).toMatchObject({ click_count: 4, daily: 4, events: 0 });
      });

      it('reports every click line equal to the fixture counts and imports no click of a skipped link', async () => {
        const result = await run();
        const report = result.stdout;
        // abc 4 and ABC 3.
        expect(figure(report, 'Clicks imported as events')).toBe(7);
        // abc 3, ABC 2 and 4f 4.
        expect(figure(report, 'Clicks folded into daily counts')).toBe(9);
        // abc 10 - 7 and hello-world 5 - 0.
        expect(figure(report, 'Clicks only in link totals')).toBe(8);
        // The counters of ftp1 (2) and admin (1).
        expect(figure(report, 'Clicks of skipped links')).toBe(3);
        // xyz, Abc and `abc ` (a trailing space).
        expect(figure(report, 'Orphan clicks')).toBe(3);
        expect(report).toMatch(/^Totals raised above YOURLS\s+1 link$/m);
        const all = await clickTables();
        expect(all.events).toHaveLength(7);
        expect(all.days.reduce((sum, row) => sum + row.count, 0)).toBe(16);
        // ftp1 and admin were skipped: no link, so no click of theirs.
        expect(all.events.some((row) => row.country === 'FR')).toBe(false);
        const event = captured.lines.find((line) => line['event'] === 'import.completed');
        expect(event).toMatchObject({ clicksEvents: 7, clicksDaily: 9, clicksOrphan: 3 });
      });

      it('gives a renamed link the clicks of its YOURLS keyword', async () => {
        const result = await run(['--on-conflict', 'rename']);
        expect(result.code).toBe(0);
        const renamed = /^ {2}admin -> (\S+)$/m.exec(result.stdout)?.[1];
        expect(renamed).toBeDefined();
        expect((await events()).filter((row) => row.keyword === renamed)).toEqual([
          {
            keyword: renamed,
            occurred_at: '2026-12-03 10:00:00',
            country: 'FR',
            referrer_host: null,
            browser: 'Firefox',
            os: 'Windows',
            device: 'desktop',
          },
        ]);
        expect(figure(result.stdout, 'Clicks imported as events')).toBe(8);
        expect(figure(result.stdout, 'Clicks of skipped links')).toBe(2);
      });

      it('makes every click an event with CLICK_RETENTION_DAYS 0', async () => {
        const result = await run([], { config: configOf({ CLICK_RETENTION_DAYS: '0' }) });
        expect(figure(result.stdout, 'Clicks imported as events')).toBe(16);
        expect(figure(result.stdout, 'Clicks folded into daily counts')).toBe(0);
        expect(await events()).toHaveLength(16);
        expect((await events()).filter((row) => row.keyword === '4f')).toHaveLength(4);
      });

      it('imports no click twice on a re-run, with skip and with rename', async () => {
        for (const mode of ['skip', 'rename']) {
          await db().execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
          await run(['--on-conflict', mode]);
          const before = { tables: await clickTables(), totals: await totals() };
          const again = await run(['--on-conflict', mode]);
          expect(again.code).toBe(0);
          expect(figure(again.stdout, 'Clicks imported as events')).toBe(0);
          expect(figure(again.stdout, 'Clicks folded into daily counts')).toBe(0);
          expect(figure(again.stdout, 'Clicks only in link totals')).toBe(0);
          expect({ tables: await clickTables(), totals: await totals() }).toEqual(before);
        }
      });

      it('in a dry run calls neither recordClick nor recordHistoricalDays and prints the numbers of the real run', async () => {
        let writes = 0;
        const spy = (stats: ImportDeps['stats']): ImportDeps['stats'] => ({
          deriveClickFields: stats.deriveClickFields,
          recordClick: (...args) => {
            writes += 1;
            return stats.recordClick(...args);
          },
          recordHistoricalDays: (...args) => {
            writes += 1;
            return stats.recordHistoricalDays(...args);
          },
        });
        const dry = await run(['--dry-run'], { wrapStats: spy });
        expect(dry.code).toBe(0);
        expect(writes).toBe(0);
        expect(await clickTables()).toEqual({ events: [], days: [] });
        const real = await run([], { wrapStats: spy });
        // 7 events and one call of recordHistoricalDays for each of abc, ABC and 4f.
        expect(writes).toBe(7 + 3);
        const clickLines = (report: string) =>
          report
            .split('\n')
            .filter((line) => line.startsWith('Clicks') || line.startsWith('Orphan'));
        expect(clickLines(dry.stdout)).toEqual(clickLines(real.stdout));
        expect(clickLines(real.stdout)).toHaveLength(5);
      });

      it('rolls the batch back when stats does not find the link, and exits 1', async () => {
        const result = await run([], {
          wrapStats: (stats) => ({ ...stats, recordHistoricalDays: () => Promise.resolve(false) }),
        });
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('The import stopped on an error (ClickNotRecorded).');
        expect(await totals()).toEqual([]);
      });

      it('leaves no address, full user agent or full referrer in any table, log line or output', async () => {
        const outputs: string[] = [];
        for (const args of [[], ['--on-conflict', 'rename'], ['--dry-run']]) {
          await db().execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
          const result = await run(args);
          expect(result.code).toBe(0);
          outputs.push(result.stdout, result.stderr);
        }
        const v = FIXTURE_CLICK_VALUES;
        const secrets = [
          v.firefox,
          v.safari,
          v.crawler,
          // Distinctive parts of the user agents, in case one were stored cut.
          'Gecko/20100101',
          'Googlebot/2.1',
          'iPhone OS 17_5',
          v.gb,
          v.jp,
          v.unknown,
          v.newsReferrer,
          '/a?b=1',
          v.privateReferrer,
          '192.168.1.1',
          v.cutReferrer.slice(0, 40),
          // The creator address of each YOURLS link.
          '203.0.113.9',
        ];
        await expectNoTrace(db(), captured.lines, secrets);
        for (const output of outputs) {
          for (const secret of secrets) expect(output).not.toContain(secret);
        }
      });
    },
    skipWithoutDatabase,
  );
}

/** 1,500 clicks inside retention (the lower click ids) and 1,000 before the cut-off. */
const BIG_EVENTS = 1500;
const BIG_DAILY = 1000;
const BIG_COUNTER = 2600;
const two = (n: number) => String(n).padStart(2, '0');
const BIG_FIXTURE = {
  links: [{ keyword: 'big', url: 'https://example.test/big', clicks: BIG_COUNTER }],
  clicks: [
    ...Array.from({ length: BIG_EVENTS }, (_, i) => ({
      shorturl: 'big',
      clickTime: `2026-12-${two(1 + (i % 15))} ${two(i % 24)}:${two(i % 60)}:00`,
      countryCode: 'DE',
    })),
    ...Array.from({ length: BIG_DAILY }, (_, i) => ({
      shorturl: 'big',
      clickTime: `2026-0${1 + (i % 5)}-${two(1 + (i % 28))} 10:00:00`,
    })),
  ],
};

describeEngines(
  'the click import of a link whose clicks span several pages on $name',
  (engine) => {
    let testDb: TestDatabase;
    let fixture: YourlsFixture;
    let ownerName: string;
    const captured = captureLogger();
    const db = () => testDb.database.db;
    const config = (): Config =>
      testConfig({
        PUBLIC_URL: 'https://sho.rt',
        DATABASE_URL: testDb.url,
        SITE_TIMEZONE: 'Europe/Berlin',
        CLICK_RETENTION_DAYS: '180',
      });
    const run = (
      options: {
        signal?: AbortSignal;
        wrapStats?: (stats: ImportDeps['stats']) => ImportDeps['stats'];
      } = {},
    ): Promise<ImportRun> =>
      runImportForTest(
        ['--owner', ownerName],
        importDeps({
          db: db(),
          config: config(),
          log: captured.logger,
          countries: fixtureCountries(),
          now: () => new Date(STANDARD_CLOCK),
          ...(options.wrapStats === undefined ? {} : { wrapStats: options.wrapStats }),
        }),
        { YOURLS_MYSQL_URL: fixture.url, YOURLS_MYSQL_PASSWORD: fixture.password },
        options.signal,
      );
    const stored = async () =>
      (
        await db().execute<{ links: number; click_count: number; events: number; daily: number }>(
          sql`SELECT (SELECT count(*) FROM links)::int AS links,
                     COALESCE((SELECT max(click_count) FROM links), 0)::int AS click_count,
                     (SELECT count(*) FROM click_events)::int AS events,
                     COALESCE((SELECT sum(count) FROM click_daily), 0)::int AS daily`,
        )
      ).rows[0];

    beforeAll(async () => {
      testDb = await createTestDatabase();
      setLogger(captured.logger);
      await runMigrations(testDb.database.pool, { log: captured.logger });
      ownerName = (await createTestUser(db(), { passwords: fakePasswords() })).username;
      fixture = await createYourlsFixture(engine, BIG_FIXTURE);
    });
    afterAll(async () => {
      await fixture?.drop();
      await testDb?.drop();
    });
    beforeEach(async () => {
      await db().execute(sql`TRUNCATE links RESTART IDENTITY CASCADE`);
    });

    it('imports all 2,500 clicks across three pages and keeps the counter as the total', async () => {
      const result = await run();
      expect(result.code).toBe(0);
      expect(figure(result.stdout, 'Clicks imported as events')).toBe(BIG_EVENTS);
      expect(figure(result.stdout, 'Clicks folded into daily counts')).toBe(BIG_DAILY);
      expect(figure(result.stdout, 'Clicks only in link totals')).toBe(
        BIG_COUNTER - BIG_EVENTS - BIG_DAILY,
      );
      // Every event also adds to its day.
      expect(await stored()).toEqual({
        links: 1,
        click_count: BIG_COUNTER,
        events: BIG_EVENTS,
        daily: BIG_EVENTS + BIG_DAILY,
      });
    }, 60_000);

    it('stops when the signal aborts after the first page, exits 1 and commits nothing of the batch', async () => {
      const controller = new AbortController();
      let calls = 0;
      const result = await run({
        signal: controller.signal,
        wrapStats: (stats) => ({
          ...stats,
          recordClick: (...args) => {
            calls += 1;
            // The last click of the first page.
            if (calls === 1000) controller.abort();
            return stats.recordClick(...args);
          },
        }),
      });
      expect(result.code).toBe(1);
      expect(calls).toBe(1000);
      expect(result.stderr).toContain('The import was stopped.');
      expect(await stored()).toEqual({ links: 0, click_count: 0, events: 0, daily: 0 });
    }, 60_000);
  },
  skipWithoutDatabase,
);
