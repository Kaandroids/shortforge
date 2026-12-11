import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import { buildApp } from './app.js';
import { createDatabase, readVersion } from './operations/index.js';

const databaseUrl = process.env['DATABASE_URL'];
const inCi = process.env['CI'] === 'true';
const skip = !databaseUrl && !inCi;

if (skip) {
  console.warn('SKIPPED healthz integration test: DATABASE_URL is not set (it is required in CI).');
}

describe.skipIf(skip)('GET /healthz against PostgreSQL', () => {
  const database = createDatabase(databaseUrl);

  afterAll(async () => {
    await database.close();
  });

  it('reports the database as ok', async () => {
    // In CI a missing DATABASE_URL must fail, not skip.
    expect(databaseUrl, 'DATABASE_URL must be set in CI').toBeTruthy();
    const app = await buildApp({
      version: readVersion(),
      checkDatabase: database.check,
      logger: pino({ level: 'silent' }),
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', version: readVersion(), database: 'ok' });
  });
});
