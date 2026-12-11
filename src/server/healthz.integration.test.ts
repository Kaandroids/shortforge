import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import { buildApp } from './app.js';
import { readVersion } from './operations/index.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('GET /healthz against PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('reports the database as ok', async () => {
    const app = await buildApp({
      version: readVersion(),
      checkDatabase: testDb.database.check,
      logger: pino({ level: 'silent' }),
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', version: readVersion(), database: 'ok' });
  });
});
