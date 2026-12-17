import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLinks } from './links/index.js';
import { createCliApp, createTasks } from './compose.js';
import { runMigrations, setLogger } from './operations/index.js';
import { createTestUser, fakePasswords } from './test/accounts.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('the composition of the command', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });

  it('uses the real authenticate: an unknown session cookie is refused and cleared', async () => {
    const app = await createCliApp({
      config: testConfig(),
      logger: captureLogger().logger,
      database: testDb.database,
      version: '1.2.3',
    });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { cookie: `sf_session=${'g'.repeat(43)}` },
      });
      expect(response.statusCode).toBe(401);
      // The denyAll authenticator never touches the reply, so it sends no clearing cookie.
      expect(String(response.headers['set-cookie'])).toContain('Max-Age=0');
    } finally {
      await app.close();
    }
  });

  describe('createTasks', () => {
    const DAY = 86_400_000;

    it('registers the two tasks with their first delays and a period of 24 hours', () => {
      const { logger } = captureLogger();
      const tasks = createTasks({ config: testConfig(), database: testDb.database, logger });
      expect(
        tasks.map(({ name, firstDelayMs, everyMs }) => ({ name, firstDelayMs, everyMs })),
      ).toEqual([
        { name: 'click-retention', firstDelayMs: 60_000, everyMs: DAY },
        { name: 'session-purge', firstDelayMs: 120_000, everyMs: DAY },
      ]);
    });

    it('the session-purge task removes an expired session, keeps a live one and logs the count', async () => {
      const { db } = testDb.database;
      const user = await createTestUser(db, { passwords: fakePasswords() });
      const now = Date.now();
      const insert = (hash: string, expires: number) =>
        db.execute(
          sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
              VALUES (${hash}, ${user.id}, ${new Date(now - DAY)}, ${new Date(now - DAY)}, ${new Date(expires)})`,
        );
      await insert('a'.repeat(64), now - 1000);
      await insert('b'.repeat(64), now + 10 * DAY);
      const captured = captureLogger();
      const tasks = createTasks({
        config: testConfig(),
        database: testDb.database,
        logger: captured.logger,
      });
      await tasks.find((task) => task.name === 'session-purge')?.run(new AbortController().signal);
      const left = await testDb.database.pool.query<{ token_hash: string }>(
        'SELECT token_hash FROM sessions',
      );
      expect(left.rows.map((row) => row.token_hash)).toEqual(['b'.repeat(64)]);
      expect(captured.lines.find((line) => line['msg'] === 'sessions.purged')).toMatchObject({
        level: 30,
        deleted: 1,
      });
    });

    it('the click-retention task deletes an event older than the retention and keeps a new one', async () => {
      const { db, pool } = testDb.database;
      const created = await createLinks({
        db,
        config: testConfig(),
        fetchTitle: () => Promise.resolve(null),
      }).createLink(
        { url: 'https://example.test/retention', keyword: 'retention' },
        { actor: { id: 'operator', username: 'operator' } },
      );
      const now = Date.now();
      await pool.query(
        `INSERT INTO click_events (link_id, occurred_at) VALUES ($1, $2), ($1, $3)`,
        [created.link.id, new Date(now - 400 * DAY), new Date(now - DAY)],
      );
      const tasks = createTasks({
        config: testConfig({ CLICK_RETENTION_DAYS: '365' }),
        database: testDb.database,
        logger: captureLogger().logger,
      });
      await tasks
        .find((task) => task.name === 'click-retention')
        ?.run(new AbortController().signal);
      const rows = await pool.query('SELECT 1 FROM click_events WHERE link_id = $1', [
        created.link.id,
      ]);
      expect(rows.rowCount).toBe(1);
    });
  });
});
