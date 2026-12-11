import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCliApp } from './compose.js';
import { runMigrations } from './operations/index.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('the composition of the command', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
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
});
