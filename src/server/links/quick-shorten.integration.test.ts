import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccounts } from '../accounts/index.js';
import { runMigrations, type Db } from '../operations/index.js';
import { fakePasswords } from '../test/accounts.js';
import { buildTestApp } from '../test/app.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createLinks } from './index.js';
import { links } from './schema.js';

describe.skipIf(skipWithoutDatabase)('quick shorten against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let app: FastifyInstance;
  let webRoot: string;
  const count = async (): Promise<number> => (await db.select().from(links)).length;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    webRoot = mkdtempSync(join(tmpdir(), 'sf-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>app</title>');
    const config = testConfig();
    const accounts = createAccounts({ db, config, passwords: fakePasswords() });
    const linkModule = createLinks({ db, config, fetchTitle: () => Promise.resolve(null) });
    ({ app } = await buildTestApp({
      config,
      webRoot,
      authenticate: accounts.authenticate,
      features: [accounts.feature, linkModule.feature],
    }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
    await testDb.drop();
  });

  it('serves the app for /admin?u=… and creates no link: there is no ?u= page', async () => {
    const before = await count();
    for (const url of [
      '/admin?u=https%3A%2F%2Fexample.test%2Fx',
      '/admin/?u=https://example.test/x&t=T',
      '/admin/new?url=https%3A%2F%2Fexample.test%2Fx&title=T&keyword=abc',
    ]) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toContain('text/html');
    }
    expect(await count()).toBe(before);
  });

  it('has no JSONP, callback or action path in the OpenAPI document', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const document = response.json<{ paths: Record<string, Record<string, unknown>> }>();
    expect(
      Object.keys(document.paths).filter((path) => /jsonp|callback|action/i.test(path)),
    ).toEqual([]);
    expect(document.paths['/links']).toBeDefined();
    expect(response.body).not.toMatch(/jsonp/i);
  });

  it('answers GET /links?callback=cb as plain JSON or an error, never as script, and creates nothing', async () => {
    const before = await count();
    const response = await app.inject({ method: 'GET', url: '/api/v1/links?callback=cb' });
    expect(response.headers['content-type']).toMatch(/json/);
    expect(response.body.startsWith('cb(')).toBe(false);
    expect(() => JSON.parse(response.body) as unknown).not.toThrow();
    expect(await count()).toBe(before);
  });
});
