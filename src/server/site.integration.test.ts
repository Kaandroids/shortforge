import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { problemSchema } from '../shared/problem.js';
import { siteSchema } from '../shared/site.js';
import {
  createSetupGate,
  getSiteName,
  runMigrations,
  setSetting,
  siteFeature,
  type Db,
} from './operations/index.js';
import { buildTestApp } from './test/app.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('GET /site and the admin app against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let app: FastifyInstance;
  let webRoot: string;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    webRoot = mkdtempSync(join(tmpdir(), 'sf-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>app</title>');
    const config = testConfig({ SITE_TIMEZONE: 'Europe/Berlin', PUBLIC_STATS: 'true' });
    ({ app } = await buildTestApp({
      config,
      webRoot,
      features: [
        siteFeature({
          db,
          config,
          setup: createSetupGate({ db, hasUsers: () => Promise.resolve(true) }),
          createUser: () => Promise.reject(new Error('not used')),
        }),
      ],
    }));
  });
  afterAll(async () => {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
    await testDb.drop();
  });

  it('answers the default name and the settings of the site without a credential', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/site' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(siteSchema.parse(response.json())).toEqual({
      siteName: 'Shortforge',
      publicUrl: 'http://localhost:3000',
      publicStats: true,
      siteTimezone: 'Europe/Berlin',
    });
  });

  it('answers the stored name, and getSiteName agrees', async () => {
    await setSetting(db, 'site_name', 'My links');
    const response = await app.inject({ method: 'GET', url: '/api/v1/site' });
    expect(siteSchema.parse(response.json()).siteName).toBe('My links');
    expect(await getSiteName(db)).toBe('My links');
  });

  it('serves the app for /admin and any /admin path', async () => {
    for (const url of ['/admin', '/admin/', '/admin/users', '/admin/no/such/route']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toContain('text/html');
      expect(response.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
    }
  });

  it('keeps an unknown API path a Problem Details 404', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/users' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(problemSchema.parse(response.json()).status).toBe(404);
  });
});
