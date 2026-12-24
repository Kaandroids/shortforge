import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, runMigrations } from './operations/index.js';
import { buildTestApp } from './test/app.js';
import { captureLogger } from './test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('errors against PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('keeps the SQL, the parameters and the database message out of the logs and the response', async () => {
    const { app, lines } = await buildTestApp({ database: testDb.database });
    const probe = `leak-probe-${randomBytes(4).toString('hex')}`;
    const { db } = testDb.database;
    app.get('/db-leak', async () => {
      const insert = () =>
        db.execute(sql`INSERT INTO settings (key, value) VALUES (${probe}, '"x"')`);
      await insert();
      await insert();
      return 'unreachable';
    });
    const response = await app.inject({ method: 'GET', url: '/db-leak?probe=q1' });
    await app.close();
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(probe);
    expect(response.body).not.toContain('settings');
    const logged = JSON.stringify(lines);
    for (const forbidden of [
      probe,
      'INSERT',
      'VALUES',
      'duplicate key',
      'Failed query',
      'params',
      'Key (key)',
    ]) {
      expect(logged).not.toContain(forbidden);
    }
    const failure = lines.find((line) => line['msg'] === 'request failed');
    expect(failure).toBeDefined();
    const cause = (failure?.['err'] as { cause?: Record<string, unknown> }).cause;
    expect(cause).toMatchObject({ code: '23505', constraint: 'settings_pkey' });
    expect((failure?.['err'] as { stack: string }).stack).toContain('    at ');
    expect(lines.filter((line) => line['msg'] === 'request')).toHaveLength(1);
  });

  it('answers 503 in both forms when the database is down, without a log line in the response', async () => {
    const unreachable = createDatabase('postgres://127.0.0.1:1/unreachable');
    const captured = captureLogger();
    captured.logger.level = 'debug';
    const { app } = await buildTestApp({ database: unreachable, logger: captured.logger });
    const { lines } = captured;
    app.get('/page', async () => {
      await unreachable.db.execute(sql`SELECT 1`);
      return 'ok';
    });
    app.get('/api/v1/thing', async () => {
      await unreachable.db.execute(sql`SELECT 1`);
      return 'ok';
    });
    const page = await app.inject({ method: 'GET', url: '/page' });
    const api = await app.inject({ method: 'GET', url: '/api/v1/thing' });
    await app.close();
    await unreachable.close();
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('<title>Service unavailable</title>');
    expect(page.body).toContain('<h1>Service unavailable</h1>');
    expect(page.body).toContain('<p>Try again in a few minutes.</p>');
    expect(page.body).toContain(`<code>${page.headers['x-request-id'] as string}</code>`);
    expect(api.statusCode).toBe(503);
    expect(api.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(api.json()).toMatchObject({ type: 'urn:shortforge:problem:unavailable' });
    for (const body of [page.body, api.body]) {
      expect(body).not.toContain('ECONNREFUSED');
      expect(body).not.toContain('127.0.0.1');
    }
    expect(lines.length).toBeGreaterThan(0);
  });
});
