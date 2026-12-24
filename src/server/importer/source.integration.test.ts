import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createYourlsFixture,
  describeEngines,
  type FixtureClick,
  type FixtureLink,
  type YourlsFixture,
} from '../test/yourls.js';
import {
  openYourlsSource,
  openYourlsSourceForTest,
  SourceError,
  type SourceOptions,
  type YourlsSource,
} from './source.js';

function optionsFor(fixture: YourlsFixture, overrides: Partial<SourceOptions> = {}): SourceOptions {
  return {
    target: {
      user: fixture.user,
      host: fixture.host,
      port: fixture.port,
      database: fixture.database,
    },
    password: fixture.password,
    prefix: fixture.prefix,
    ...overrides,
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

const links: FixtureLink[] = [
  { keyword: 'abc', url: 'https://example.test/lower', title: 'Lower', clicks: 10 },
  { keyword: 'ABC', url: 'https://example.test/upper', title: '', clicks: 3 },
  { keyword: 'hello-world', url: 'https://example.test/h', title: null, clicks: 0 },
  { keyword: '4f', url: 'https://example.test/4f', timestamp: '0000-00-00 00:00:00' },
  { keyword: 'big', url: `https://example.test/${'x'.repeat(3000)}`, title: 'T'.repeat(1500) },
  { keyword: 'padded', url: '   https://example.test/padded  ' },
];

function manyClicks(shorturl: string, count: number): FixtureClick[] {
  return Array.from({ length: count }, (_, index) => ({
    shorturl,
    clickTime: `2026-01-01 00:${String(Math.floor(index / 60) % 60).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`,
    userAgent: 'Mozilla/5.0',
  }));
}

const clicks: FixtureClick[] = [
  ...manyClicks('abc', 2500),
  // Not clicks of `abc`: another case, a trailing space, and an unknown keyword.
  { shorturl: 'ABC', clickTime: '2026-01-02 00:00:00' },
  { shorturl: 'ABC', clickTime: '2026-01-02 00:00:01' },
  { shorturl: 'abc ', clickTime: '2026-01-02 00:00:02' },
  { shorturl: 'Abc', clickTime: '2026-01-02 00:00:03' },
  { shorturl: 'xyz', clickTime: '2026-01-02 00:00:04' },
  // A zero click time is no click.
  { shorturl: 'abc', clickTime: '0000-00-00 00:00:00' },
  {
    shorturl: 'hello-world',
    clickTime: '2026-01-03 10:00:00',
    referrer: 'r'.repeat(200),
    userAgent: 'u'.repeat(255),
    ipAddress: '2001:218::1',
    countryCode: 'DE',
  },
];

describeEngines('YOURLS reader on $name', (engine) => {
  {
    let fixture: YourlsFixture;
    let source: YourlsSource;

    beforeAll(async () => {
      fixture = await createYourlsFixture(engine, { links, clicks });
      source = await openYourlsSource(optionsFor(fixture));
    });
    afterAll(async () => {
      await source.close();
      await fixture.drop();
    });

    it('connects with a user that has SELECT on the two tables only, and finds the schema complete', async () => {
      expect(await source.checkSchema()).toEqual([]);
      expect(await source.countLinks()).toBe(links.length);
    });

    it('reads links in binary keyword order with a key-set cursor, uppercase before lowercase', async () => {
      const seen: string[] = [];
      let after: string | undefined;
      for (;;) {
        const page = await source.readLinks(after, 2);
        seen.push(...page.map((link) => link.keyword));
        if (page.length < 2) break;
        after = page[page.length - 1]?.keyword;
      }
      expect(seen).toEqual(['4f', 'ABC', 'abc', 'big', 'hello-world', 'padded']);
      // A page boundary lies between ABC and abc.
      expect((await source.readLinks(undefined, 2)).map((link) => link.keyword)).toEqual([
        '4f',
        'ABC',
      ]);
      expect((await source.readLinks('ABC', 1)).map((link) => link.keyword)).toEqual(['abc']);
    });

    it('cuts values in SQL, keeps the length of a long URL and reads times as text', async () => {
      const page = await source.readLinks(undefined, 100);
      const byKeyword = new Map(page.map((link) => [link.keyword, link]));
      const big = byKeyword.get('big');
      expect(big?.url).toHaveLength(2049);
      expect(big?.urlLength).toBe(3021);
      expect(big?.title).toHaveLength(1000);
      expect(byKeyword.get('padded')).toMatchObject({
        url: 'https://example.test/padded',
        urlLength: 'https://example.test/padded'.length,
      });
      expect(byKeyword.get('ABC')).toMatchObject({ title: '', clicks: 3 });
      expect(byKeyword.get('hello-world')?.title).toBeNull();
      expect(byKeyword.get('4f')?.timestamp).toBe('0000-00-00 00:00:00');
      expect(byKeyword.get('abc')).toMatchObject({ clicks: 10 });
      expect(byKeyword.get('abc')?.timestamp).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    });

    it('reads one link by its exact keyword', async () => {
      expect((await source.readLink('ABC'))?.url).toBe('https://example.test/upper');
      expect((await source.readLink('abc'))?.url).toBe('https://example.test/lower');
      expect(await source.readLink('Abc')).toBeUndefined();
      expect(await source.readLink('abc ')).toBeUndefined();
    });

    it('counts and pages the clicks of exactly one keyword, 1,000 rows at a time, in click_id order', async () => {
      expect(await source.countClicks('abc')).toBe(2500);
      expect(await source.countClicks('ABC')).toBe(2);
      expect(await source.countClicks('xyz')).toBe(1);
      const sizes: number[] = [];
      const ids: number[] = [];
      let afterId = 0;
      for (;;) {
        const page = await source.readClicks('abc', afterId);
        sizes.push(page.length);
        ids.push(...page.map((click) => click.clickId));
        if (page.length < 1000) break;
        afterId = page[page.length - 1]?.clickId ?? 0;
      }
      expect(sizes).toEqual([1000, 1000, 500]);
      expect(ids).toEqual([...ids].sort((a, b) => a - b));
      expect(new Set(ids).size).toBe(2500);
    });

    it('reads the fields of a click cut to their lengths', async () => {
      const [click] = await source.readClicks('hello-world', 0);
      expect(click).toMatchObject({
        clickTime: '2026-01-03 10:00:00',
        ipAddress: '2001:218::1',
        countryCode: 'DE',
      });
      expect(click?.referrer).toHaveLength(200);
      expect(click?.userAgent).toHaveLength(255);
    });

    it('counts the log rows that match no link exactly as orphans', async () => {
      // abc and ABC match; `abc ` (trailing space), `Abc` and `xyz` do not; the zero-time row is
      // an orphan only by keyword, and its keyword `abc` exists.
      expect(await source.countOrphans()).toBe(3);
    });

    it('refuses a write in the same session, with a read-only error also for an administrator', async () => {
      const adminUrl = new URL(engine.adminUrl);
      const admin = await openYourlsSourceForTest({
        target: {
          user: decodeURIComponent(adminUrl.username),
          host: fixture.host,
          port: fixture.port,
          database: fixture.database,
        },
        password: decodeURIComponent(adminUrl.password),
        prefix: fixture.prefix,
      });
      try {
        const error = await failure(
          admin.raw(
            `INSERT INTO \`${fixture.prefix}log\` (click_time, shorturl, referrer, user_agent, ip_address, country_code) VALUES (NOW(), 'x', '', '', '', '')`,
          ),
        );
        expect(error).toBeInstanceOf(SourceError);
        expect((error as SourceError).code).toBe('ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION');
        const [count] = await fixture.admin.query(
          `SELECT COUNT(*) AS n FROM \`${fixture.prefix}log\` WHERE shorturl = 'x'`,
        );
        expect((count as { n: number }[])[0]?.n).toBe(0);
      } finally {
        await admin.source.close();
      }
    });

    it('refuses a write by the SELECT-only user too', async () => {
      const reader = await openYourlsSourceForTest(optionsFor(fixture));
      try {
        const error = await failure(reader.raw(`DELETE FROM \`${fixture.prefix}url\``));
        expect(error).toBeInstanceOf(SourceError);
        expect((error as SourceError).code).toMatch(
          /^ER_(TABLEACCESS_DENIED_ERROR|CANT_EXECUTE_IN_READ_ONLY_TRANSACTION)$/,
        );
        expect(await reader.source.countLinks()).toBe(links.length);
      } finally {
        await reader.source.close();
      }
    });

    it('ends a statement that takes longer than the query timeout with a SourceError, and drops the connection', async () => {
      const reader = await openYourlsSourceForTest(optionsFor(fixture), 300);
      const started = Date.now();
      const error = await failure(reader.raw('SELECT SLEEP(5)'));
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(error).toBeInstanceOf(SourceError);
      expect((error as SourceError).code).toBe('PROTOCOL_SEQUENCE_TIMEOUT');
      // The connection is not used again: the next call fails the same way, and close() is prompt.
      const next = await failure(reader.source.countLinks());
      expect((next as SourceError).code).toBe('PROTOCOL_SEQUENCE_TIMEOUT');
      await reader.source.close();
      expect(Date.now() - started).toBeLessThan(3_000);
    });

    it('closes at once while a statement is still running', async () => {
      const reader = await openYourlsSourceForTest(optionsFor(fixture));
      // The driver may never settle a statement of a dropped connection; nothing waits for it.
      void failure(reader.raw('SELECT SLEEP(5)'));
      const started = Date.now();
      await reader.source.close();
      expect(Date.now() - started).toBeLessThan(1_000);
    });

    it('reads one consistent snapshot: rows added after the connection are not seen', async () => {
      const early = await openYourlsSource(optionsFor(fixture));
      await early.countLinks();
      await fixture.admin.query(
        `INSERT INTO \`${fixture.prefix}url\` (keyword, url, title, ip, clicks) VALUES ('late', 'https://example.test/late', '', '', 0)`,
      );
      try {
        expect(await early.countLinks()).toBe(links.length);
        const fresh = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await fresh.countLinks()).toBe(links.length + 1);
        } finally {
          await fresh.close();
        }
      } finally {
        await early.close();
        await fixture.admin.query(`DELETE FROM \`${fixture.prefix}url\` WHERE keyword = 'late'`);
      }
    });

    it('answers ER_ACCESS_DENIED_ERROR for a wrong password, with no user or host in the error', async () => {
      const error = await failure(
        openYourlsSource(optionsFor(fixture, { password: 'probe-wrong-password' })),
      );
      expect(error).toBeInstanceOf(SourceError);
      expect((error as SourceError).code).toBe('ER_ACCESS_DENIED_ERROR');
      const shown = `${String(error)} ${JSON.stringify(error)}`;
      for (const secret of [fixture.user, fixture.host, fixture.database, 'probe-wrong-password']) {
        expect(shown).not.toContain(secret);
      }
    });

    it('answers ER_BAD_DB_ERROR or ER_DBACCESS_DENIED_ERROR for an unknown database', async () => {
      const error = await failure(
        openYourlsSource(
          optionsFor(fixture, {
            target: { ...optionsFor(fixture).target, database: 'no_such_probe_db' },
          }),
        ),
      );
      expect((error as SourceError).code).toMatch(/^ER_(BAD_DB_ERROR|DBACCESS_DENIED_ERROR)$/);
    });

    it('refuses a certificate it cannot check with ssl=verify, with a TLS code and no host', async () => {
      const error = await failure(
        openYourlsSource(
          optionsFor(fixture, {
            target: { ...optionsFor(fixture).target, ssl: { mode: 'verify' } },
          }),
        ),
      );
      expect(error).toBeInstanceOf(SourceError);
      // MySQL 8.4 offers a self-signed certificate; the MariaDB image offers no TLS at all.
      expect((error as SourceError).code).toMatch(
        /^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|HANDSHAKE_NO_SSL_SUPPORT|HANDSHAKE_SSL_ERROR|ERR_TLS_[A-Z_]+)$/,
      );
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(fixture.host);
    });

    it.runIf(engine.name === 'mysql')(
      'connects with ssl=required to a server with a self-signed certificate',
      async () => {
        const encrypted = await openYourlsSource(
          optionsFor(fixture, {
            target: { ...optionsFor(fixture).target, ssl: { mode: 'required' } },
          }),
        );
        try {
          expect(await encrypted.countLinks()).toBe(links.length);
        } finally {
          await encrypted.close();
        }
      },
    );

    it('keeps only SELECT, SET SESSION TRANSACTION READ ONLY and START TRANSACTION in the server query log', async () => {
      let logged: YourlsFixture | undefined;
      try {
        logged = await createYourlsFixture(engine, { links, clicks: manyClicks('abc', 5) });
        await fixture.admin.query("SET GLOBAL log_output = 'TABLE'");
        await fixture.admin.query("SET GLOBAL general_log = 'ON'");
        const reader = await openYourlsSource(optionsFor(logged));
        await reader.checkSchema();
        await reader.countLinks();
        await reader.readLinks(undefined, 10);
        await reader.readLinks('ABC', 10);
        await reader.readLink('abc');
        await reader.countClicks('abc');
        await reader.readClicks('abc', 0);
        await reader.countOrphans();
        await reader.close();
        const [rows] = await fixture.admin.query(
          'SELECT command_type, CONVERT(argument USING utf8mb4) AS argument FROM mysql.general_log WHERE user_host LIKE ?',
          [`%${logged.user}%`],
        );
        const entries = (rows as { command_type: string; argument: string }[]).map((row) => ({
          type: row.command_type,
          text: row.argument,
        }));
        const queries = entries
          .filter((entry) => entry.type === 'Query')
          .map((entry) => entry.text);
        expect(queries.length).toBeGreaterThan(8);
        for (const text of queries) {
          expect(text).toMatch(/^(SELECT |SET SESSION TRANSACTION READ ONLY$|START TRANSACTION)/);
        }
        expect(queries[0]).toBe('SET SESSION TRANSACTION READ ONLY');
        expect(queries[1]).toBe('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
        // No prepared statements, and nothing but a connection and a quit besides the queries.
        for (const entry of entries) expect(['Query', 'Connect', 'Quit']).toContain(entry.type);
      } finally {
        await fixture.admin.query("SET GLOBAL general_log = 'OFF'");
        await logged?.drop();
      }
    });
  }
});

describeEngines('YOURLS reader schema checks on $name', (engine) => {
  {
    it('names a missing column: a fixture without title', async () => {
      const fixture = await createYourlsFixture(engine, {
        omitColumn: { table: 'url', column: 'title' },
      });
      try {
        const source = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await source.checkSchema()).toEqual([
            { kind: 'column', table: 'yourls_url', column: 'title' },
          ]);
        } finally {
          await source.close();
        }
      } finally {
        await fixture.drop();
      }
    });

    it('names a missing table: a wrong prefix, also the empty prefix', async () => {
      const fixture = await createYourlsFixture(engine, { prefix: 'sho_' });
      try {
        for (const [prefix, tables] of [
          ['yourls_', ['yourls_url', 'yourls_log']],
          ['', ['url', 'log']],
        ] as const) {
          const source = await openYourlsSource(optionsFor(fixture, { prefix }));
          try {
            expect(await source.checkSchema()).toEqual(
              tables.map((table) => ({ kind: 'table', table })),
            );
          } finally {
            await source.close();
          }
        }
        const right = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await right.checkSchema()).toEqual([]);
        } finally {
          await right.close();
        }
      } finally {
        await fixture.drop();
      }
    });

    it('finds the tables of an empty prefix', async () => {
      const fixture = await createYourlsFixture(engine, {
        prefix: '',
        links: [{ keyword: 'a', url: 'https://example.test/a' }],
      });
      try {
        const source = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await source.checkSchema()).toEqual([]);
          expect(await source.countLinks()).toBe(1);
        } finally {
          await source.close();
        }
      } finally {
        await fixture.drop();
      }
    });

    it('reports a keyword column that is not case-sensitive', async () => {
      const fixture = await createYourlsFixture(engine, { caseInsensitiveKeyword: true });
      try {
        const source = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await source.checkSchema()).toEqual([
            { kind: 'keyword-collation', table: 'yourls_url' },
          ]);
        } finally {
          await source.close();
        }
      } finally {
        await fixture.drop();
      }
    });

    it('reports a keyword column wider than 100 characters', async () => {
      const fixture = await createYourlsFixture(engine, { keywordLength: 255 });
      try {
        const source = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await source.checkSchema()).toEqual([
            { kind: 'keyword-length', table: 'yourls_url' },
          ]);
        } finally {
          await source.close();
        }
      } finally {
        await fixture.drop();
      }
    });

    it.runIf(engine.name === 'mysql')(
      'leaves public key retrieval off for a host that is not local: the driver refuses, with its code',
      async () => {
        const fixture = await createYourlsFixture(engine, { links });
        try {
          // 0.0.0.0 reaches this machine but is neither loopback nor a private address.
          const error = await failure(
            openYourlsSource(
              optionsFor(fixture, { target: { ...optionsFor(fixture).target, host: '0.0.0.0' } }),
            ),
          );
          expect(error).toBeInstanceOf(SourceError);
          expect((error as SourceError).code).toBe('PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED');
        } finally {
          await fixture.drop();
        }
      },
    );

    it.runIf(engine.name === 'mysql')(
      'decides public key retrieval from the resolved addresses, not from the form of the name',
      async () => {
        // Each case needs a user the server has not authenticated yet: caching_sha2_password
        // needs the key only for a user's first sign-in.
        const attempt = async (host: string, addresses: string[]): Promise<unknown> => {
          const fixture = await createYourlsFixture(engine, { links });
          try {
            const options = optionsFor(fixture);
            return await openYourlsSource({
              ...options,
              target: { ...options.target, host },
              resolveHost: () => Promise.resolve(addresses),
            }).then(
              async (source) => {
                await source.close();
                return 'connected';
              },
              (caught: unknown) => caught,
            );
          } finally {
            await fixture.drop();
          }
        };
        // A name without a dot that a search domain could send anywhere: 0.0.0.0 reaches this
        // machine but is not a loopback or private address.
        const dotless = await attempt('yourls-db', ['0.0.0.0']);
        expect((dotless as SourceError).code).toBe('PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED');
        // One public address among private ones is enough to refuse.
        const mixed = await attempt('yourls-db', ['0.0.0.0', '127.0.0.1']);
        expect((mixed as SourceError).code).toBe('PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED');
        // A dotted name whose every address is loopback is local.
        expect(await attempt('yourls-db.example.test', ['127.0.0.1'])).toBe('connected');
      },
    );

    it('counts the clicks of a keyword exactly on a small upgraded log table, where the index lookup alone would match every case', async () => {
      const few = [
        { shorturl: 'abc', clickTime: '2026-01-01 00:00:00' },
        { shorturl: 'abc', clickTime: '2026-01-01 00:00:01' },
        { shorturl: 'abc', clickTime: '2026-01-01 00:00:02' },
        { shorturl: 'ABC', clickTime: '2026-01-01 00:00:03' },
        { shorturl: 'ABC', clickTime: '2026-01-01 00:00:04' },
        { shorturl: 'Abc', clickTime: '2026-01-01 00:00:05' },
      ];
      for (const ddl of ['current', 'upgraded'] as const) {
        const fixture = await createYourlsFixture(engine, { ddl, links, clicks: few });
        try {
          const source = await openYourlsSource(optionsFor(fixture));
          try {
            expect(await source.checkSchema()).toEqual([]);
            expect(await source.countClicks('abc')).toBe(3);
            expect(await source.countClicks('ABC')).toBe(2);
            expect((await source.readClicks('abc', 0)).length).toBe(3);
            expect((await source.readClicks('ABC', 0)).length).toBe(2);
            expect(await source.countOrphans()).toBe(1);
          } finally {
            await source.close();
          }
        } finally {
          await fixture.drop();
        }
      }
    });

    it('matches the log exactly on the upgraded log table: case, trailing space and orphans', async () => {
      const fixture = await createYourlsFixture(engine, { ddl: 'upgraded', links, clicks });
      try {
        const source = await openYourlsSource(optionsFor(fixture));
        try {
          expect(await source.checkSchema()).toEqual([]);
          expect(await source.countClicks('abc')).toBe(2500);
          expect(await source.countClicks('ABC')).toBe(2);
          const sizes: number[] = [];
          let afterId = 0;
          for (;;) {
            const page = await source.readClicks('abc', afterId);
            sizes.push(page.length);
            if (page.length < 1000) break;
            afterId = page[page.length - 1]?.clickId ?? 0;
          }
          expect(sizes).toEqual([1000, 1000, 500]);
          expect((await source.readClicks('ABC', 0)).map((click) => click.clickTime)).toEqual([
            '2026-01-02 00:00:00',
            '2026-01-02 00:00:01',
          ]);
          expect(await source.countOrphans()).toBe(3);
        } finally {
          await source.close();
        }
      } finally {
        await fixture.drop();
      }
    });
  }
});
