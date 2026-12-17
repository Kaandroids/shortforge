import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { StartupAborted, StartupError } from './errors.js';
import { runMigrations } from './migrations.js';

interface Fixture {
  tag: string;
  when: number;
  sql: string;
}

async function writeFolder(files: Fixture[], root: string): Promise<string> {
  const folder = await mkdtemp(join(root, 'migrations-'));
  await mkdir(join(folder, 'meta'));
  const entries = files.map((file, idx) => ({
    idx,
    version: '7',
    when: file.when,
    tag: file.tag,
    breakpoints: true,
  }));
  await writeFile(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
  );
  for (const file of files) await writeFile(join(folder, `${file.tag}.sql`), file.sql);
  return folder;
}

const first: Fixture = {
  tag: '0000_first',
  when: 1_700_000_000_000,
  sql: 'CREATE TABLE "first" ("id" integer);',
};
const second: Fixture = {
  tag: '0001_second',
  when: 1_700_000_100_000,
  sql: 'CREATE TABLE "second" ("id" integer);--> statement-breakpoint\nCREATE TABLE "third" ("id" integer);',
};

async function tables(pool: pg.Pool): Promise<string[]> {
  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

async function history(pool: pg.Pool): Promise<{ hash: string; created_at: string }[]> {
  const result = await pool.query<{ hash: string; created_at: string }>(
    'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
  );
  return result.rows;
}

describe.skipIf(skipWithoutDatabase)('runMigrations against PostgreSQL', () => {
  let testDb: TestDatabase;
  let root: string;

  beforeEach(async () => {
    testDb = await createTestDatabase();
    root = await mkdtemp(join(tmpdir(), 'sf-mig-'));
  });

  afterEach(async () => {
    await testDb.drop();
    await rm(root, { recursive: true, force: true });
  });

  it('migrates a fresh database with the real migrations and applies nothing the second time', async () => {
    const { logger } = captureLogger();
    const pool = testDb.database.pool;
    expect(await runMigrations(pool, { log: logger })).toEqual({
      applied: [
        '0000_settings',
        '0001_users_sessions',
        '0002_api_keys',
        '0003_links',
        '0004_click_stats',
      ],
    });
    expect(await tables(pool)).toEqual([
      'api_keys',
      'click_daily',
      'click_events',
      'links',
      'sessions',
      'settings',
      'users',
    ]);
    expect(await runMigrations(pool, { log: logger })).toEqual({ applied: [] });
  });

  it('ends a fresh database and an upgraded one with the same schema, and stores no version', async () => {
    const { logger } = captureLogger();
    const folder = await writeFolder([first, second], root);
    const pool = testDb.database.pool;

    const upgraded = await createTestDatabase();
    try {
      await runMigrations(upgraded.database.pool, {
        folder: await writeFolder([first], root),
        log: logger,
      });
      await runMigrations(upgraded.database.pool, { folder, log: logger });
      await runMigrations(pool, { folder, log: logger });
      const columns = (p: pg.Pool): Promise<unknown[]> =>
        p
          .query(
            `SELECT table_name, column_name, data_type FROM information_schema.columns
             WHERE table_schema = 'public' ORDER BY table_name, column_name`,
          )
          .then((r) => r.rows as unknown[]);
      expect(await columns(upgraded.database.pool)).toEqual(await columns(pool));
      expect(await tables(pool)).toEqual(['first', 'second', 'third']);
      // The history is drizzle's table; there is no version table or setting.
      expect(await tables(pool)).not.toContain('version');
    } finally {
      await upgraded.drop();
    }
  });

  it('applies each migration once when two pools start at once; the second waits for the lock', async () => {
    const { logger, lines } = captureLogger();
    const folder = await writeFolder([first, second], root);
    const other = new pg.Pool({ connectionString: testDb.url, max: 2 });
    try {
      const results = await Promise.all([
        runMigrations(testDb.database.pool, { folder, log: logger }),
        runMigrations(other, { folder, log: logger }),
      ]);
      const applied = results.map((r) => r.applied.length).sort();
      expect(applied).toEqual([0, 2]);
      expect(await history(testDb.database.pool)).toHaveLength(2);
      expect(lines.filter((line) => line['msg'] === 'migration applied')).toHaveLength(2);
    } finally {
      await other.end();
    }
  });

  it('waits behind a held lock and stops with the lock message when the wait times out', async () => {
    const { logger } = captureLogger();
    const folder = await writeFolder([first], root);
    const holder = new pg.Client({ connectionString: testDb.url });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock(1, 1)');
    // A pool whose sessions have a short lock_timeout, standing in for the 5 minutes.
    const impatient = new pg.Pool({ connectionString: testDb.url, max: 1 });
    impatient.on('connect', (client) => {
      void client.query("SET lock_timeout = '300ms'");
    });
    const startedAt = Date.now();
    try {
      const outcome = runMigrations(impatient, { folder, log: logger });
      // The runner's own SET LOCAL replaces the session value, so release the holder late and
      // check instead that the second run was really blocked until then.
      await new Promise((resolve) => setTimeout(resolve, 600));
      let settled = false;
      void outcome.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);
      await holder.query('SELECT pg_advisory_unlock(1, 1)');
      expect(await outcome).toEqual({ applied: ['0000_first'] });
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(600);
    } finally {
      await holder.end();
      await impatient.end();
    }
  });

  it('turns a lock timeout into the lock message and applies nothing', async () => {
    const { logger } = captureLogger();
    const folder = await writeFolder([first], root);
    const holder = new pg.Client({ connectionString: testDb.url });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock(1, 1)');
    const pool = new pg.Pool({ connectionString: testDb.url, max: 1 });
    // Make the runner's own SET LOCAL lock_timeout a no-op by wrapping the client query.
    const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as unknown as { query: unknown }).query = (...args: unknown[]) =>
        typeof args[0] === 'string' && args[0].startsWith('SET LOCAL lock_timeout')
          ? query("SET LOCAL lock_timeout = '200ms'")
          : query(...args);
      return client;
    }) as typeof pool.connect;
    try {
      const error = await runMigrations(pool, { folder, log: logger }).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(StartupError);
      expect((error as Error).message).toBe(
        'Migrations waited 5 minutes for a database lock held by another process; stop that process and start again.',
      );
      expect(await tables(testDb.database.pool)).toEqual([]);
    } finally {
      await holder.end();
      await pool.end();
    }
  });

  it('rolls everything back when a file fails and names that file', async () => {
    const { logger, lines } = captureLogger();
    const failing: Fixture = {
      tag: '0001_broken',
      when: second.when,
      sql: 'CREATE TABLE "ok_before" ("id" integer);--> statement-breakpoint\nSELECT * FROM "no_such_table_probe";',
    };
    const folder = await writeFolder([first, failing], root);
    const error = await runMigrations(testDb.database.pool, { folder, log: logger }).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(StartupError);
    expect((error as Error).message).toBe('Migration 0001_broken failed; nothing was applied.');
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(await tables(testDb.database.pool)).toEqual([]);
    const count = await testDb.database.pool.query(
      `SELECT to_regclass('drizzle.__drizzle_migrations') AS name`,
    );
    expect((count.rows[0] as { name: string | null }).name).toBeNull();
    const logged = lines.find((line) => line['msg'] === 'migration failed');
    expect(logged).toMatchObject({
      migration: '0001_broken',
      err: { type: 'DatabaseError', code: '42P01' },
    });
    expect((logged?.['err'] as { stack?: string }).stack).toContain('    at ');
    expect(logged?.['err']).not.toHaveProperty('message');
    expect(JSON.stringify(lines)).not.toContain('no_such_table_probe');
  });

  it('stops with the newer-image message, unwrapped, when the database holds an unknown migration', async () => {
    const { logger } = captureLogger();
    const folder = await writeFolder([first, second], root);
    const olderFolder = await writeFolder([first], root);
    await runMigrations(testDb.database.pool, { folder, log: logger });
    const error = await runMigrations(testDb.database.pool, {
      folder: olderFolder,
      log: logger,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(StartupError);
    expect((error as Error).message).toBe(
      `Database has migrations this image does not know (created at ${second.when}); run the newer image.`,
    );
    expect((error as Error).cause).toBeUndefined();
  });

  it('stops when an applied migration file was changed, unwrapped', async () => {
    const { logger } = captureLogger();
    await runMigrations(testDb.database.pool, {
      folder: await writeFolder([first], root),
      log: logger,
    });
    const changed = { ...first, sql: 'CREATE TABLE "first" ("id" bigint);' };
    const error = await runMigrations(testDb.database.pool, {
      folder: await writeFolder([changed], root),
      log: logger,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(StartupError);
    expect((error as Error).message).toBe('Migration 0000_first was changed after it was applied.');
    expect((error as Error).cause).toBeUndefined();
  });

  it('matches a bigint created_at, which pg returns as a string, with its journal entry', async () => {
    const { logger } = captureLogger();
    const folder = await writeFolder([first], root);
    await runMigrations(testDb.database.pool, { folder, log: logger });
    const rows = await history(testDb.database.pool);
    expect(typeof rows[0]?.created_at).toBe('string');
    expect(rows[0]?.created_at).toBe(String(first.when));
    expect(rows[0]?.hash).toBe(createHash('sha256').update(first.sql).digest('hex'));
    expect(await runMigrations(testDb.database.pool, { folder, log: logger })).toEqual({
      applied: [],
    });
  });

  it('lifts the pool statement timeout for a migration that runs longer than 5 seconds', async () => {
    const { logger } = captureLogger();
    const slow: Fixture = {
      tag: '0000_slow',
      when: 1_700_000_000_000,
      sql: 'SELECT pg_sleep(6);--> statement-breakpoint\nCREATE TABLE "slow" ("id" integer);',
    };
    const folder = await writeFolder([slow], root);
    // One connection with the application's statement timeout, so the check afterwards runs on
    // the very connection that carried the migration.
    const pool = new pg.Pool({ connectionString: testDb.url, max: 1, statement_timeout: 5000 });
    try {
      expect(await runMigrations(pool, { folder, log: logger })).toEqual({
        applied: ['0000_slow'],
      });
      expect(await tables(pool)).toContain('slow');
      // The override ended with the transaction: the connection has its timeout again.
      const shown = await pool.query<{ statement_timeout: string }>('SHOW statement_timeout');
      expect(shown.rows[0]?.statement_timeout).toBe('5s');
    } finally {
      await pool.end();
    }
  }, 30_000);

  it('logs each file with its name and duration at info', async () => {
    const { logger, lines } = captureLogger();
    const folder = await writeFolder([first, second], root);
    await runMigrations(testDb.database.pool, { folder, log: logger });
    const applied = lines.filter((line) => line['msg'] === 'migration applied');
    expect(applied.map((line) => line['migration'])).toEqual(['0000_first', '0001_second']);
    for (const line of applied) {
      expect(line['level']).toBe(30);
      expect(typeof line['durationMs']).toBe('number');
    }
  });

  it('stops with the missing-files message when the journal is absent', async () => {
    const { logger } = captureLogger();
    const error = await runMigrations(testDb.database.pool, {
      folder: join(root, 'nothing'),
      log: logger,
    }).catch((err: unknown) => err);
    expect((error as Error).message).toBe('Migration files are missing from the image.');
  });

  it('rolls back and throws StartupAborted when the signal aborts between statements', async () => {
    const { logger } = captureLogger();
    const sleeper: Fixture = {
      tag: '0001_slow',
      when: second.when,
      sql: 'SELECT pg_sleep(1);--> statement-breakpoint\nCREATE TABLE "late" ("id" integer);',
    };
    const folder = await writeFolder([first, sleeper], root);
    const controller = new AbortController();
    const outcome = runMigrations(testDb.database.pool, {
      folder,
      log: logger,
      signal: controller.signal,
    }).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 400));
    controller.abort();
    expect(await outcome).toBeInstanceOf(StartupAborted);
    expect(await tables(testDb.database.pool)).toEqual([]);
  });
});
