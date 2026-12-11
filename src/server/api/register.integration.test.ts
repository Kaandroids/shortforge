import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { fixtureFeature } from '../test/fixture-routes.js';

const key = { authorization: 'Bearer test-key' };

describe.skipIf(skipWithoutDatabase)('the API framework against PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('answers a route that queries the database', async () => {
    const { app } = await buildTestApp({
      database: testDb.database,
      features: [fixtureFeature(testDb.database.db)],
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/db', headers: key });
    await app.close();
    expect(response.statusCode).toBe(200);
  });

  it('answers 503 unavailable when the database is stopped', async () => {
    const unreachable = createDatabase('postgres://127.0.0.1:1/unreachable');
    const { app, lines } = await buildTestApp({
      database: unreachable,
      features: [fixtureFeature(unreachable.db)],
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/db', headers: key });
    await app.close();
    await unreachable.close();
    expect(response.statusCode).toBe(503);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    const body = response.json<{ type: string; requestId: string }>();
    expect(body.type).toBe('urn:shortforge:problem:unavailable');
    expect(body.requestId).toBe(response.headers['x-request-id']);
    expect(response.body).not.toContain('ECONNREFUSED');
    expect(lines.filter((line) => line['msg'] === 'request failed')).toHaveLength(1);
  });

  it('keeps the SQL, the parameters and the database message out of the answer and the logs', async () => {
    const { app, lines } = await buildTestApp({
      database: testDb.database,
      features: [fixtureFeature(testDb.database.db)],
    });
    const response = await app.inject({ method: 'GET', url: '/api/v1/db-leak', headers: key });
    await app.close();
    expect(response.statusCode).toBe(500);
    expect(response.json<{ type: string }>().type).toBe('urn:shortforge:problem:server-error');
    expect(response.body).not.toContain('leak-probe');
    expect(response.body).not.toContain('settings');
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain('leak-probe');
    expect(logged).not.toContain('INSERT');
    const failure = lines.find((line) => line['msg'] === 'request failed');
    const cause = (failure?.['err'] as { cause?: Record<string, unknown> }).cause;
    expect(cause).toMatchObject({ code: '23505', constraint: 'settings_pkey' });
  });
});
