import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import {
  createYourlsFixture,
  skipWithoutMysql,
  yourlsEngines,
  type YourlsEngineConfig,
  type YourlsFixture,
} from '../test/yourls.js';
import { createLinks } from '../links/index.js';
import { runMigrations, setLogger } from '../operations/index.js';
import { createStats } from '../stats/index.js';
import { runImportCommand, type ImportDeps, type ImportExitCode } from './index.js';
import { runImportYourls } from '../commands/import-yourls.js';
import type { SourceOptions } from './source.js';

function streams(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: (text: string) => err.push(text) },
      env,
    },
    all: () => out.join('') + err.join(''),
  };
}

describe.skipIf(skipWithoutDatabase || skipWithoutMysql).each(yourlsEngines())(
  'the import command against the YOURLS fixture on $name',
  (engine: YourlsEngineConfig) => {
    let testDb: TestDatabase;
    let fixture: YourlsFixture;
    let deps: ImportDeps;
    let ownerName: string;

    const links = [
      { keyword: 'abc', url: 'https://example.test/a', clicks: 4 },
      { keyword: 'ABC', url: 'https://example.test/b', clicks: 1 },
      { keyword: 'next', url: 'https://example.test/n' },
    ];
    const clicks = [
      { shorturl: 'abc', clickTime: '2026-01-01 10:00:00' },
      { shorturl: 'nobody', clickTime: '2026-01-01 10:00:00' },
      { shorturl: 'nobody', clickTime: '2026-01-01 10:00:01' },
    ];

    const env = () => ({
      YOURLS_MYSQL_URL: fixture.url,
      YOURLS_MYSQL_PASSWORD: fixture.password,
    });
    const argv = (...more: string[]) => ['--owner', ownerName, ...more];
    const prepare = () => Promise.resolve(deps);
    const pgCounts = async () =>
      (
        await testDb.database.db.execute<{ links: number; events: number; daily: number }>(
          sql`SELECT (SELECT count(*) FROM links)::int AS links,
                     (SELECT count(*) FROM click_events)::int AS events,
                     (SELECT count(*) FROM click_daily)::int AS daily`,
        )
      ).rows[0];
    /** The secrets of this run that no output may contain. */
    const secrets = () => [
      fixture.user,
      fixture.host,
      fixture.database,
      fixture.password,
      fixture.url,
    ];

    beforeAll(async () => {
      testDb = await createTestDatabase();
      const { logger } = captureLogger();
      setLogger(logger);
      await runMigrations(testDb.database.pool, { log: logger });
      const config = testConfig({ DATABASE_URL: testDb.url });
      const owner = await createTestUser(testDb.database.db, { passwords: fakePasswords() });
      ownerName = owner.username;
      deps = {
        db: testDb.database.db,
        config,
        log: logger,
        links: createLinks({ db: testDb.database.db, config }),
        stats: createStats({ db: testDb.database.db, config, log: logger }),
      };
      fixture = await createYourlsFixture(engine, { links, clicks });
    });
    afterAll(async () => {
      await fixture?.drop();
      await testDb?.drop();
    });

    it('reads the counts it finds, prints them, exits 0 and writes nothing to PostgreSQL', async () => {
      const before = await pgCounts();
      const s = streams(env());
      expect(await runImportCommand(argv(), s.io, prepare)).toBe(0);
      expect(s.out.join('')).toBe(
        'YOURLS database read. Nothing was written.\nLinks found  3\nOrphan clicks  2\n',
      );
      expect(s.err).toEqual([]);
      expect(await pgCounts()).toEqual(before);
    });

    it('does the same with --dry-run', async () => {
      const s = streams(env());
      expect(await runImportCommand(argv('--dry-run'), s.io, prepare)).toBe(0);
      expect(s.out.join('')).toContain('Links found  3');
    });

    it('reaches the command through runImportYourls with the real preparation and composition', async () => {
      const s = streams({
        ...env(),
        PUBLIC_URL: 'https://sho.rt.test',
        DATABASE_URL: testDb.url,
        LOG_LEVEL: 'info',
      });
      const { createImportDeps } = await import('../compose.js');
      const code = await runImportYourls(argv(), {
        env: s.io.env,
        stdout: s.io.stdout,
        stderr: s.io.stderr,
        logStream: s.io.stderr,
        signals: { on: () => undefined, off: () => undefined, exit: () => undefined },
        createDeps: createImportDeps,
      });
      expect(code).toBe(0);
      expect(s.out.join('')).toContain('Links found  3');
    });

    it('exits 1 for an unknown owner without connecting to YOURLS', async () => {
      const s = streams(env());
      const openSource = vi.fn<(options: SourceOptions) => never>();
      const code = await runImportCommand(['--owner', 'nobody-here'], s.io, () =>
        Promise.resolve({ ...deps, openSource }),
      );
      expect(code).toBe(1);
      expect(s.err.join('')).toBe('No Shortforge user is named nobody-here.\n');
      expect(openSource).not.toHaveBeenCalled();
    });

    it('exits 1 naming the missing column of a fixture without title', async () => {
      const broken = await createYourlsFixture(engine, {
        omitColumn: { table: 'url', column: 'title' },
      });
      try {
        const s = streams({ YOURLS_MYSQL_URL: broken.url, YOURLS_MYSQL_PASSWORD: broken.password });
        expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
        expect(s.err.join('')).toBe(
          'Column title of table yourls_url was not found. Upgrade YOURLS to 1.8 or later before importing.\n',
        );
        expect(s.out).toEqual([]);
        for (const secret of [broken.user, broken.host, broken.database, broken.password]) {
          expect(s.all()).not.toContain(secret);
        }
      } finally {
        await broken.drop();
      }
    });

    it('exits 1 naming the missing table for a wrong prefix', async () => {
      const s = streams(env());
      expect(await runImportCommand(argv('--prefix', 'sho_'), s.io, prepare)).toBe(1);
      expect(s.err.join('')).toBe(
        'Table sho_url was not found. Check --prefix.\nTable sho_log was not found. Check --prefix.\n',
      );
    });

    it('exits 1 naming the case-insensitive keyword column', async () => {
      const broken = await createYourlsFixture(engine, { caseInsensitiveKeyword: true });
      try {
        const s = streams({ YOURLS_MYSQL_URL: broken.url, YOURLS_MYSQL_PASSWORD: broken.password });
        expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
        expect(s.err.join('')).toBe(
          'The keyword column of yourls_url is not case-sensitive. Upgrade YOURLS to 1.8 or later before importing.\n',
        );
      } finally {
        await broken.drop();
      }
    });

    it('exits 1 with ER_ACCESS_DENIED_ERROR for a wrong password, with no secret in any output', async () => {
      const s = streams({ ...env(), YOURLS_MYSQL_PASSWORD: 'probe-wrong-password-7e2' });
      expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
      expect(s.err.join('')).toBe(
        'Could not connect to the YOURLS database (ER_ACCESS_DENIED_ERROR).\n',
      );
      for (const secret of [...secrets(), 'probe-wrong-password-7e2']) {
        expect(s.all()).not.toContain(secret);
      }
    });

    it('exits 1 with ECONNREFUSED for a closed port', async () => {
      const s = streams({ ...env(), YOURLS_MYSQL_URL: `mysql://probeuser@127.0.0.1:1/probedb` });
      expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
      expect(s.err.join('')).toBe('Could not connect to the YOURLS database (ECONNREFUSED).\n');
      expect(s.all()).not.toContain('probeuser');
      expect(s.all()).not.toContain('probedb');
    });

    it('exits 1 with the TLS code for ssl=verify against a certificate it cannot check, without the host', async () => {
      const s = streams({ ...env(), YOURLS_MYSQL_URL: `${fixture.url}?ssl=verify` });
      expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
      expect(s.err.join('')).toMatch(
        /^Could not connect to the YOURLS database \((HANDSHAKE_NO_SSL_SUPPORT|HANDSHAKE_SSL_ERROR|[A-Z_]*SELF_SIGNED[A-Z_]*|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_TLS_[A-Z_]+)\)\.\n$/,
      );
      expect(s.all()).not.toContain(fixture.host);
    });

    it('exits 1 for an unreadable ssl-ca file, with a fixed message', async () => {
      const s = streams({
        ...env(),
        YOURLS_MYSQL_URL: `${fixture.url}?ssl=verify&ssl-ca=/nonexistent/probe-ca.pem`,
      });
      expect(await runImportCommand(argv(), s.io, prepare)).toBe(1);
      expect(s.err.join('')).toBe('The ssl-ca file cannot be read.\n');
    });

    it('never throws: a source that fails in the middle gives exit 1 and a code only', async () => {
      const s = streams(env());
      const code: ImportExitCode = await runImportCommand(argv(), s.io, () =>
        Promise.resolve({
          ...deps,
          openSource: () =>
            Promise.reject(Object.assign(new Error('probe-host exploded'), { code: 'ECONNRESET' })),
        }),
      );
      expect(code).toBe(1);
      expect(s.err.join('')).toBe('The import stopped on an error (ECONNRESET).\n');
    });
  },
);

describe.skipIf(skipWithoutDatabase)('preparation failures', () => {
  it('exits 1 without composing or connecting when the database holds a migration this build does not know', async () => {
    const testDb = await createTestDatabase();
    try {
      await runMigrations(testDb.database.pool, { log: captureLogger().logger });
      await testDb.database.db.execute(
        sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('unknown', 99999999999999)`,
      );
      const err: string[] = [];
      const out: string[] = [];
      const createDeps = vi.fn(() => {
        throw new Error('the preparation must stop before the composition');
      });
      const code = await runImportYourls(
        ['--owner', 'someone', '--mysql-url', 'mysql://reader@127.0.0.1:1/yourls'],
        {
          env: {
            PUBLIC_URL: 'https://sho.rt.test',
            DATABASE_URL: testDb.url,
            LOG_LEVEL: 'info',
            YOURLS_MYSQL_PASSWORD: 'probe-pw',
          },
          stdout: { write: (text: string) => out.push(text) },
          stderr: { write: (text: string) => err.push(text) },
          logStream: { write: (text: string) => err.push(text) },
          signals: { on: () => undefined, off: () => undefined, exit: () => undefined },
          createDeps,
        },
      );
      expect(code).toBe(1);
      expect(createDeps).not.toHaveBeenCalled();
      expect(out).toEqual([]);
      expect(err.join('')).not.toContain('probe-pw');
    } finally {
      await testDb.drop();
    }
  });
});
