import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { importDeps, runImportForTest, type ImportRun } from '../test/import.js';
import { createTestLink } from '../test/links.js';
import {
  createYourlsFixture,
  describeEngines,
  STANDARD_FIXTURE,
  type FixtureLink,
  type YourlsFixture,
} from '../test/yourls.js';
import { createLinks, type TitleFetcher } from '../links/index.js';
import { runMigrations, setLogger, type Config } from '../operations/index.js';
import type { ImportDeps } from './index.js';
import { openYourlsSource, SourceError, type YourlsSource } from './source.js';

type LinkRow = {
  keyword: string;
  url: string;
  title: string | null;
  created_at: string;
  click_count: number;
  created_by: string | null;
};

/** The number on the line that starts with `label`. */
function figure(report: string, label: string): number {
  const found = new RegExp(`^${label}\\s+([\\d,]+)`, 'm').exec(report);
  if (found?.[1] === undefined) throw new Error(`no line ${label}`);
  return Number(found[1].replaceAll(',', ''));
}

/**
 * Opens the real source and replaces its `countClicks` once `armed()` is true: the test decides
 * what the statement does then.
 */
function sourceWithCountClicks(
  armed: () => boolean,
  replacement: () => Promise<number>,
): NonNullable<ImportDeps['openSource']> {
  return async (options) => {
    const real = await openYourlsSource(options);
    const wrapped: YourlsSource = {
      ...real,
      countClicks: (keyword) => (armed() ? replacement() : real.countClicks(keyword)),
    };
    return wrapped;
  };
}

/** The report's count lines, without the duration. */
function countLines(report: string): string[] {
  return report
    .split('\n')
    .slice(1, 11)
    .filter((line) => !line.startsWith('Duration'));
}

describeEngines(
  'the link import against the YOURLS fixture on $name',
  (engine) => {
    let testDb: TestDatabase;
    let fixture: YourlsFixture;
    let ownerId: string;
    let ownerName: string;
    let otherId: string;
    const captured = captureLogger();

    const env = () => ({
      YOURLS_MYSQL_URL: fixture.url,
      YOURLS_MYSQL_PASSWORD: fixture.password,
    });
    const configOf = (extra: Record<string, string> = {}): Config =>
      testConfig({ PUBLIC_URL: 'https://sho.rt', DATABASE_URL: testDb.url, ...extra });
    const run = (
      args: string[],
      options: {
        config?: Config;
        randomKeyword?: (length: number) => string;
        wrapLinks?: Parameters<typeof importDeps>[0]['wrapLinks'];
        afterBatch?: (batch: number) => Promise<void>;
        signal?: AbortSignal;
        openSource?: ImportDeps['openSource'];
        fetchTitle?: TitleFetcher;
      } = {},
    ): Promise<ImportRun> =>
      runImportForTest(
        ['--owner', ownerName, ...args],
        importDeps({
          db: testDb.database.db,
          config: options.config ?? configOf(),
          log: captured.logger,
          ...(options.randomKeyword === undefined ? {} : { randomKeyword: options.randomKeyword }),
          ...(options.wrapLinks === undefined ? {} : { wrapLinks: options.wrapLinks }),
          ...(options.afterBatch === undefined ? {} : { afterBatch: options.afterBatch }),
          ...(options.openSource === undefined ? {} : { openSource: options.openSource }),
          ...(options.fetchTitle === undefined ? {} : { fetchTitle: options.fetchTitle }),
        }),
        env(),
        options.signal,
      );
    const snapshot = async (): Promise<LinkRow[]> =>
      (
        await testDb.database.db.execute<LinkRow>(
          sql`SELECT keyword, url, title, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, click_count::int AS click_count, created_by FROM links ORDER BY keyword`,
        )
      ).rows;
    const audits = () => captured.lines.filter((line) => line['event'] === 'import.completed');
    const keywords = async () => (await snapshot()).map((row) => row.keyword);

    beforeAll(async () => {
      testDb = await createTestDatabase();
      setLogger(captured.logger);
      await runMigrations(testDb.database.pool, { log: captured.logger });
      const owner = await createTestUser(testDb.database.db, { passwords: fakePasswords() });
      ownerId = owner.id;
      ownerName = owner.username;
      otherId = (await createTestUser(testDb.database.db, { passwords: fakePasswords() })).id;
      fixture = await createYourlsFixture(engine, STANDARD_FIXTURE);
    });
    afterAll(async () => {
      await fixture?.drop();
      await testDb?.drop();
    });
    beforeEach(async () => {
      await testDb.database.db.execute(sql`TRUNCATE links RESTART IDENTITY CASCADE`);
      // A link of another user that takes the keyword `taken` with another URL.
      await createTestLink(
        createLinks({
          db: testDb.database.db,
          config: configOf(),
          ownAddresses: () => Promise.resolve([]),
        }),
        { id: otherId, username: 'other' },
        { keyword: 'taken', url: 'https://example.test/other-taken' },
      );
      captured.lines.length = 0;
    });

    it('imports with skip: every outcome, the rules of keywords and URLs, and exit 0 when links were skipped', async () => {
      const fetchTitle = vi.fn<TitleFetcher>(() => Promise.resolve(null));
      const result = await run([], { fetchTitle });
      expect(fetchTitle).not.toHaveBeenCalled();
      expect(result.code).toBe(0);
      const report = result.stdout;
      expect(report.startsWith('YOURLS import report\n')).toBe(true);
      expect(figure(report, 'Links read')).toBe(20);
      expect(figure(report, 'Links imported')).toBe(11);
      expect(report).toMatch(
        /^Links skipped\s+9 {3}url_scheme 2, url_invalid 1, url_too_long 1, short_url_loop 1, keyword_invalid 1, keyword_reserved 1, keyword_taken 1, url_duplicate 1$/m,
      );
      expect(figure(report, 'Orphan clicks')).toBe(3);
      // The YOURLS counters of ftp1 (2) and admin (1).
      expect(figure(report, 'Clicks of skipped links')).toBe(3);
      expect(report).toContain('Skipped:\n  admin  keyword_reserved\n  bad.kw  keyword_invalid\n');
      expect(report).toContain('  dup2  url_duplicate\n');
      expect(report).toContain('  taken  keyword_taken\n');
      expect(report).toContain('Total raised:\n  ABC  5 logged clicks, YOURLS counted 3\n');
      // Never a URL, a title or an address.
      expect(report).not.toContain('example.test');
      expect(report).not.toContain('Lower');

      const rows = await snapshot();
      expect(rows.map((row) => row.keyword)).toEqual(
        // Binary order of the database is not the order here: compare as sets.
        expect.arrayContaining(['abc', 'ABC', 'hello-world', '4f', 'frag1', 'frag2', 'dup1']),
      );
      expect(new Set(rows.map((row) => row.keyword))).toEqual(
        new Set([
          'taken',
          'abc',
          'ABC',
          'hello-world',
          '4f',
          'frag1',
          'frag2',
          'dup1',
          'padded',
          'notitle',
          'bigtitle',
          'zero',
        ]),
      );
      const byKeyword = new Map(rows.map((row) => [row.keyword, row]));
      // The link of another user is untouched.
      expect(byKeyword.get('taken')?.url).toBe('https://example.test/other-taken');
      expect(byKeyword.get('taken')?.created_by).toBe(otherId);
      // Case is kept: two links.
      expect(byKeyword.get('abc')?.url).toBe('https://example.test/lower');
      expect(byKeyword.get('ABC')?.url).toBe('https://example.test/upper');
      expect(byKeyword.get('dup1')?.created_by).toBe(ownerId);
      // Created times are the YOURLS times read as UTC; a zero time is 1970.
      expect(byKeyword.get('4f')?.created_at).toBe('2020-02-29T23:59:59Z');
      expect(byKeyword.get('dup1')?.created_at).toBe('2024-05-05T05:05:05Z');
      expect(byKeyword.get('zero')?.created_at).toBe('1970-01-01T00:00:00Z');
      // Titles: kept, empty stays empty (null), cut and cleaned, never fetched.
      expect(byKeyword.get('abc')?.title).toBe('Lower');
      expect(byKeyword.get('notitle')?.title).toBeNull();
      expect(byKeyword.get('hello-world')?.title).toBeNull();
      expect(byKeyword.get('bigtitle')?.title).toBe('x'.repeat(997));
      // The long URL with leading spaces is stored trimmed.
      expect(byKeyword.get('padded')?.url.length).toBe(2046);
      expect(byKeyword.get('padded')?.url.startsWith('https://')).toBe(true);
      // The YOURLS counter; raised to the logged rows when they are more.
      expect(byKeyword.get('abc')?.click_count).toBe(10);
      expect(byKeyword.get('ABC')?.click_count).toBe(5);
      expect(byKeyword.get('hello-world')?.click_count).toBe(5);
      // Progress on stderr, counts only.
      expect(result.stderr).toBe(
        'Batch 1: 20 of 20 links read, 11 imported, 9 skipped, 16 clicks.\n',
      );
    });

    it('imports both links of a same-URL pair with ALLOW_DUPLICATE_URLS true', async () => {
      const result = await run([], { config: configOf({ ALLOW_DUPLICATE_URLS: 'true' }) });
      expect(result.code).toBe(0);
      expect(figure(result.stdout, 'Links imported')).toBe(12);
      expect(await keywords()).toEqual(expect.arrayContaining(['dup1', 'dup2']));
      expect(result.stdout).not.toContain('url_duplicate');
    });

    it('with rename gives a conflicting keyword a random one, lists old -> new, and skips URL errors', async () => {
      const result = await run(['--on-conflict', 'rename']);
      expect(result.code).toBe(0);
      const report = result.stdout;
      expect(figure(report, 'Links read')).toBe(20);
      expect(report).toMatch(/^Links imported\s+14 {3}\(of which renamed: 3\)$/m);
      expect(report).toMatch(
        /^Links skipped\s+6 {3}url_scheme 2, url_invalid 1, url_too_long 1, short_url_loop 1, url_duplicate 1$/m,
      );
      const renamed = [...report.matchAll(/^ {2}(\S+) -> (\S+)$/gm)].map((m) => [m[1], m[2]]);
      expect(renamed.map(([from]) => from).sort()).toEqual(['admin', 'bad.kw', 'taken']);
      for (const [, to] of renamed) expect(to).toMatch(/^[A-Za-z0-9]{6}$/);
      const rows = await snapshot();
      expect(rows.length).toBe(15);
      // The renamed link keeps the YOURLS URL and time; the keyword `taken` stays another user's.
      const adminRow = rows.find((row) => row.url === 'https://example.test/admin');
      expect(adminRow?.keyword).toBe(renamed.find(([from]) => from === 'admin')?.[1]);
      expect(adminRow?.created_by).toBe(ownerId);
      expect(rows.find((row) => row.keyword === 'taken')?.created_by).toBe(otherId);
      expect(result.stderr).toBe(
        'Batch 1: 20 of 20 links read, 11 imported, 6 skipped, 16 clicks.\nRenaming: 3 of 3.\n',
      );
    });

    it('draws again when the random keyword is one that a later YOURLS link needs', async () => {
      const own = await createYourlsFixture(engine, {
        links: [
          { keyword: 'admin', url: 'https://example.test/a1' },
          { keyword: 'zzz001', url: 'https://example.test/z1' },
        ],
      });
      try {
        const draws = ['zzz001', 'abcdef', 'ghijkl'];
        const result = await runImportForTest(
          ['--owner', ownerName, '--on-conflict', 'rename'],
          importDeps({
            db: testDb.database.db,
            config: configOf(),
            log: captured.logger,
            randomKeyword: () => draws.shift() ?? 'unused',
          }),
          { YOURLS_MYSQL_URL: own.url, YOURLS_MYSQL_PASSWORD: own.password },
        );
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('admin -> abcdef');
        const rows = await snapshot();
        expect(rows.find((row) => row.keyword === 'zzz001')?.url).toBe('https://example.test/z1');
        expect(rows.find((row) => row.keyword === 'abcdef')?.url).toBe('https://example.test/a1');
      } finally {
        await own.drop();
      }
    });

    it.each([
      ['skip', 'false'],
      ['rename', 'false'],
      ['skip', 'true'],
      ['rename', 'true'],
    ])(
      'a second run with %s (duplicates allowed %s) imports nothing and changes nothing',
      async (onConflict, duplicates) => {
        const config = configOf({ ALLOW_DUPLICATE_URLS: duplicates });
        const first = await run(['--on-conflict', onConflict], { config });
        const imported = figure(first.stdout, 'Links imported');
        const before = await snapshot();
        const second = await run(['--on-conflict', onConflict], { config });
        expect(second.code).toBe(0);
        expect(figure(second.stdout, 'Links imported')).toBe(0);
        expect(second.stdout).toMatch(
          new RegExp(`^Links skipped\\s+\\d+ {3}already_imported ${imported}\\b`, 'm'),
        );
        // A renamed link is recognised: no keyword_taken or url_duplicate for it.
        if (onConflict === 'rename') {
          expect(second.stdout).not.toContain('keyword_taken');
          expect(second.stdout).not.toContain('keyword_reserved');
          expect(second.stdout).not.toContain('keyword_invalid');
        }
        expect(await snapshot()).toEqual(before);
      },
    );

    it('a dry run writes nothing and prints the numbers a real run gives', async () => {
      for (const mode of ['skip', 'rename']) {
        await testDb.database.db.execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
        const before = await snapshot();
        const dry = await run(['--dry-run', '--on-conflict', mode]);
        expect(dry.code).toBe(0);
        expect(dry.stdout.startsWith('YOURLS import report (dry run: nothing was written)\n')).toBe(
          true,
        );
        expect(await snapshot()).toEqual(before);
        const real = await run(['--on-conflict', mode]);
        expect(countLines(dry.stdout)).toEqual(countLines(real.stdout));
        expect(dry.stderr).toBe(real.stderr);
        if (mode === 'skip') {
          expect(dry.stdout.split('\n').slice(1)).toEqual(real.stdout.split('\n').slice(1));
        }
        await testDb.database.db.execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
      }
    });

    it('a dry run with several batches finds the keywords and URLs of its earlier batches', async () => {
      const dry = await run(['--dry-run', '--batch-size', '3']);
      await testDb.database.db.execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
      const real = await run(['--batch-size', '3']);
      expect(countLines(dry.stdout)).toEqual(countLines(real.stdout));
      expect(figure(dry.stdout, 'Links imported')).toBe(11);
      expect(dry.stdout).toContain('dup2  url_duplicate');
    });

    it.each([3, 2])(
      'a dry run with rename and batch size %i, whose renames span batches, prints the numbers of the real run',
      async (size) => {
        const args = ['--on-conflict', 'rename', '--batch-size', String(size)];
        const before = await snapshot();
        const dry = await run(['--dry-run', ...args]);
        expect(dry.code).toBe(0);
        expect(await snapshot()).toEqual(before);
        const real = await run(args);
        expect(real.code).toBe(0);
        expect(countLines(dry.stdout)).toEqual(countLines(real.stdout));
        expect(dry.stdout).toMatch(/^Links imported\s+14 {3}\(of which renamed: 3\)$/m);
        const renamedFrom = (report: string) =>
          [...report.matchAll(/^ {2}(\S+) -> \S+$/gm)].map((m) => m[1]).sort();
        expect(renamedFrom(dry.stdout)).toEqual(['admin', 'bad.kw', 'taken']);
        expect(renamedFrom(real.stdout)).toEqual(renamedFrom(dry.stdout));
        // In keyword order admin, bad.kw and taken lie in different batches of the first pass;
        // with batch size 2 the rename pass has two batches too.
        expect(dry.stderr).toBe(real.stderr);
        expect(dry.stderr.match(/^Batch /gm)).toHaveLength(Math.ceil(20 / size));
        expect(dry.stderr).toContain(`Renaming: ${String(Math.min(size, 3))} of 3.\n`);
        expect(dry.stderr).toContain('Renaming: 3 of 3.\n');
      },
    );

    it('a link that needs a rename is not taken for one imported earlier when this run created its twin', async () => {
      const own = await createYourlsFixture(engine, {
        links: [
          { keyword: 'aaa', url: 'https://example.test/twin' },
          { keyword: 'admin', url: 'https://example.test/twin' },
        ],
      });
      try {
        const config = configOf({ ALLOW_DUPLICATE_URLS: 'true' });
        const once = () =>
          runImportForTest(
            ['--owner', ownerName, '--on-conflict', 'rename'],
            importDeps({ db: testDb.database.db, config, log: captured.logger }),
            { YOURLS_MYSQL_URL: own.url, YOURLS_MYSQL_PASSWORD: own.password },
          );
        const first = await once();
        expect(first.code).toBe(0);
        expect(first.stdout).toMatch(/^Links imported\s+2 {3}\(of which renamed: 1\)$/m);
        expect(first.stdout).not.toContain('already_imported');
        const rows = (await snapshot()).filter((row) => row.url === 'https://example.test/twin');
        expect(rows).toHaveLength(2);
        // Links of an earlier run are still recognised.
        const second = await once();
        expect(figure(second.stdout, 'Links imported')).toBe(0);
        expect(second.stdout).toMatch(/^Links skipped\s+2 {3}already_imported 2$/m);
      } finally {
        await own.drop();
      }
    });

    it('a source error in batch 2 keeps batch 1, prints the report so far, exits 1 with the code source', async () => {
      let batches = 0;
      const failing = await run(['--batch-size', '5'], {
        afterBatch: (batch) => {
          batches = batch;
          return Promise.resolve();
        },
        openSource: sourceWithCountClicks(
          () => batches >= 1,
          () => Promise.reject(new SourceError('PROTOCOL_SEQUENCE_TIMEOUT')),
        ),
      });
      expect(failing.code).toBe(1);
      expect(failing.stderr).toContain(
        'The import stopped on an error (PROTOCOL_SEQUENCE_TIMEOUT). Batches already committed are kept: run the same command again to continue.',
      );
      expect(failing.stdout).toContain(
        'Stopped early: the numbers cover the batches committed so far.',
      );
      expect(figure(failing.stdout, 'Links read')).toBe(5);
      expect(figure(failing.stdout, 'Links imported')).toBe(3);
      // Batch 1 stays committed; nothing of batch 2 is kept.
      expect(await keywords()).toHaveLength(1 + 3);
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({
        status: 'failed',
        errorCode: 'source',
        linksRead: 5,
        linksImported: 3,
      });
      const resumed = await run(['--batch-size', '5']);
      expect(resumed.code).toBe(0);
      expect(resumed.stdout).toMatch(/^Links skipped\s+\d+ {3}already_imported 3,/m);
    });

    it('a signal while a source statement is running rolls the open batch back at once', async () => {
      const controller = new AbortController();
      let batches = 0;
      const started = Date.now();
      const result = await run(['--batch-size', '5'], {
        signal: controller.signal,
        afterBatch: (batch) => {
          batches = batch;
          return Promise.resolve();
        },
        openSource: sourceWithCountClicks(
          () => batches >= 1,
          // A statement that does not answer; the signal comes while it waits.
          () => {
            setTimeout(() => controller.abort(), 20);
            return new Promise<number>(() => undefined);
          },
        ),
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('The import was stopped.');
      expect(figure(result.stdout, 'Links read')).toBe(5);
      expect(await keywords()).toHaveLength(1 + 3);
      expect(audits()[0]).toMatchObject({ status: 'interrupted', errorCode: 'interrupted' });
    });

    it('a failure in batch 2 keeps batch 1, prints the report so far, exits 1; a re-run gives the data of an uninterrupted run', async () => {
      let calls = 0;
      const failing = await run(['--batch-size', '5'], {
        wrapLinks: (links) => ({
          createLink: (input, context) => {
            calls += 1;
            if (calls === 8) return Promise.reject(new Error('probe failure with probe-detail'));
            return links.createLink(input, context);
          },
        }),
      });
      expect(failing.code).toBe(1);
      expect(failing.stderr).toContain(
        'The import stopped on an error (Error). Batches already committed are kept: run the same command again to continue.',
      );
      expect(failing.stderr).not.toContain('probe-detail');
      expect(failing.stdout).toContain(
        'Stopped early: the numbers cover the batches committed so far.',
      );
      expect(figure(failing.stdout, 'Links read')).toBe(5);
      expect(figure(failing.stdout, 'Links imported')).toBe(3);
      expect(await keywords()).toHaveLength(1 + 3);
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({
        status: 'failed',
        errorCode: 'unexpected',
        linksRead: 5,
        linksImported: 3,
      });

      const resumed = await run(['--batch-size', '5']);
      expect(resumed.code).toBe(0);
      expect(resumed.stdout).toMatch(/^Links skipped\s+\d+ {3}already_imported 3,/m);
      const resumedData = await snapshot();

      await testDb.database.db.execute(sql`DELETE FROM links WHERE keyword <> 'taken'`);
      const whole = await run(['--batch-size', '5']);
      expect(whole.code).toBe(0);
      expect(await snapshot()).toEqual(resumedData);
    });

    it('rolls the open batch back when the signal aborts, and exits 1 with status interrupted', async () => {
      const controller = new AbortController();
      const result = await run(['--batch-size', '5'], {
        signal: controller.signal,
        afterBatch: (batch) => {
          if (batch === 1) controller.abort();
          return Promise.resolve();
        },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        'The import was stopped. Batches already committed are kept: run the same command again to continue.',
      );
      expect(result.stdout).toContain('Stopped early');
      expect(await keywords()).toHaveLength(1 + 3);
      expect(audits()[0]).toMatchObject({ status: 'interrupted', errorCode: 'interrupted' });
    });

    it('rolls the open batch back when the signal aborts inside it', async () => {
      const controller = new AbortController();
      let calls = 0;
      const result = await run(['--batch-size', '20'], {
        signal: controller.signal,
        wrapLinks: (links) => ({
          createLink: (input, context) => {
            calls += 1;
            if (calls === 3) controller.abort();
            return links.createLink(input, context);
          },
        }),
      });
      expect(result.code).toBe(1);
      expect(await keywords()).toEqual(['taken']);
    });

    it('writes exactly one import.completed event per run with counts only, and no link.created', async () => {
      await run(['--on-conflict', 'rename']);
      expect(audits()).toHaveLength(1);
      const event = audits()[0] as Record<string, unknown>;
      expect(event).toMatchObject({
        actorId: ownerId,
        actorUsername: ownerName,
        dryRun: false,
        status: 'completed',
        linksRead: 20,
        linksImported: 14,
        linksRenamed: 3,
        linksSkipped: 6,
        clicksEvents: 8,
        clicksDaily: 9,
        clicksOrphan: 3,
      });
      expect(event['errorCode']).toBeUndefined();
      expect(typeof event['durationMs']).toBe('number');
      expect(Object.keys(event).sort()).toEqual(
        [
          'actorId',
          'actorUsername',
          'clicksDaily',
          'clicksEvents',
          'clicksOrphan',
          'dryRun',
          'durationMs',
          'event',
          'linksImported',
          'linksRead',
          'linksRenamed',
          'linksSkipped',
          'status',
        ]
          .concat(Object.keys(event).filter((key) => ['level', 'msg', 'time'].includes(key)))
          .sort(),
      );
      expect(JSON.stringify(event)).not.toMatch(/example\.test|admin|taken|bad\.kw/);
      expect(captured.lines.filter((line) => line['event'] === 'link.created')).toEqual([]);

      captured.lines.length = 0;
      await run(['--dry-run']);
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({ dryRun: true, status: 'completed' });
    });

    it('keeps the host and the database name of the source out of every import.completed event', async () => {
      await run(['--on-conflict', 'rename']);
      await run(['--dry-run']);
      await run(['--prefix', 'sho_']);
      expect(audits()).toHaveLength(3);
      expect(fixture.host).not.toBe('');
      expect(fixture.database).not.toBe('');
      for (const event of audits()) {
        const text = JSON.stringify(event);
        expect(text).not.toContain(fixture.host);
        expect(text).not.toContain(fixture.database);
      }
    });

    it('an unknown owner writes one failed event with the operator as actor, and exits 1', async () => {
      const result = await runImportForTest(
        ['--owner', 'nobody-here'],
        importDeps({ db: testDb.database.db, config: configOf(), log: captured.logger }),
        env(),
      );
      expect(result.code).toBe(1);
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({
        actorId: 'operator',
        status: 'failed',
        errorCode: 'owner',
        dryRun: false,
      });
    });

    it('writes a failed event with the code schema for a wrong prefix, without a report', async () => {
      const result = await run(['--prefix', 'sho_']);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({ status: 'failed', errorCode: 'schema' });
    });
  },
  skipWithoutDatabase,
);

describeEngines(
  'a large import holds no lock beyond its batch on $name',
  (engine) => {
    let testDb: TestDatabase;
    let large: YourlsFixture;
    let small: YourlsFixture;
    let ownerName: string;
    const captured = captureLogger();
    // The dry run reads more links than PostgreSQL's lock table holds with its defaults
    // (max_locks_per_transaction 64 x max_connections 100 = 6,400): one transaction for the
    // whole dry run would run out of shared memory. A real run commits each batch; it reads
    // fewer links to keep the suite short.
    const COUNTS = { dry: 7_000, real: 600 };

    const bulk = (count: number): FixtureLink[] =>
      Array.from({ length: count }, (_, index) => ({
        keyword: `k${String(index).padStart(4, '0')}`,
        url: `https://example.test/bulk/${index}`,
      }));

    beforeAll(async () => {
      testDb = await createTestDatabase();
      setLogger(captured.logger);
      await runMigrations(testDb.database.pool, { log: captured.logger });
      ownerName = (await createTestUser(testDb.database.db, { passwords: fakePasswords() }))
        .username;
      large = await createYourlsFixture(engine, { links: bulk(COUNTS.dry) });
      small = await createYourlsFixture(engine, { links: bulk(COUNTS.real) });
    });
    afterAll(async () => {
      await large?.drop();
      await small?.drop();
      await testDb?.drop();
    });

    const advisoryLocks = async (): Promise<number> =>
      Number(
        (
          await testDb.database.pool.query<{ n: string }>(
            "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
          )
        ).rows[0]?.n,
      );

    it.each([true, false])(
      'with %s as dry run, at most one batch of locks is held and none after a batch',
      async (dryRun) => {
        const fixture = dryRun ? large : small;
        const count = dryRun ? COUNTS.dry : COUNTS.real;
        let peak = 0;
        const afterBatch = async (): Promise<void> => {
          expect(await advisoryLocks()).toBe(0);
        };
        const result = await runImportForTest(
          ['--owner', ownerName, '--batch-size', '100', ...(dryRun ? ['--dry-run'] : [])],
          importDeps({
            db: testDb.database.db,
            config: testConfig({ PUBLIC_URL: 'https://sho.rt', DATABASE_URL: testDb.url }),
            log: captured.logger,
            afterBatch,
            wrapLinks: (real) => {
              let calls = 0;
              return {
                createLink: async (input, context) => {
                  calls += 1;
                  if (calls % 10 === 0) peak = Math.max(peak, await advisoryLocks());
                  return real.createLink(input, context);
                },
              };
            },
          }),
          { YOURLS_MYSQL_URL: fixture.url, YOURLS_MYSQL_PASSWORD: fixture.password },
        );
        expect(result.code).toBe(0);
        expect(figure(result.stdout, 'Links imported')).toBe(count);
        expect(peak).toBeGreaterThan(0);
        expect(peak).toBeLessThanOrEqual(100);
        const stored = (await testDb.database.db.execute(sql`SELECT count(*)::int AS n FROM links`))
          .rows[0] as { n: number };
        expect(stored.n).toBe(dryRun ? 0 : count);
        await testDb.database.db.execute(sql`TRUNCATE links RESTART IDENTITY CASCADE`);
      },
      120_000,
    );
  },
  skipWithoutDatabase,
);
