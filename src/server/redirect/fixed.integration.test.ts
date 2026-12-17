import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasUsers } from '../accounts/index.js';
import {
  createDatabase,
  createSetupGate,
  runMigrations,
  setLogger,
  siteFeature,
} from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { clickFrom, statsApp } from '../test/stats.js';

const icon = readFileSync(new URL('../../web/public/favicon.ico', import.meta.url));

describe.skipIf(skipWithoutDatabase)('the fixed answers against PostgreSQL', () => {
  let testDb: TestDatabase;
  let webRoot: string;
  const apps: FastifyInstance[] = [];
  const closers: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    webRoot = mkdtempSync(join(tmpdir(), 'sf-fixed-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(join(webRoot, 'favicon.ico'), icon);
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await Promise.all(closers.map((close) => close()));
    await testDb.drop();
    rmSync(webRoot, { recursive: true, force: true });
  });

  async function build(env: Record<string, string> = {}, withApp = true) {
    const findByKeyword = vi.fn(() => Promise.resolve(undefined));
    const built = await statsApp(testDb.database.db, testConfig(env), {
      webRoot: withApp ? webRoot : undefined,
      redirect: { findByKeyword },
      extraFeatures: [
        siteFeature({
          db: testDb.database.db,
          config: testConfig(env),
          setup: createSetupGate({ db: testDb.database.db, hasUsers }),
          createUser: () => Promise.reject(new Error('not used')),
        }),
      ],
    });
    apps.push(built.app);
    return { ...built, findByKeyword };
  }

  describe('GET /', () => {
    it('goes to /admin without HOME_URL, and never caches the answer', async () => {
      const { app } = await build();
      for (const url of ['/', '/?x=1']) {
        const response = await clickFrom(app, url);
        expect(response.statusCode, url).toBe(302);
        expect(response.headers['location'], url).toBe('/admin');
        expect(response.headers['cache-control'], url).toBe('no-store');
      }
      expect((await clickFrom(app, '/', { method: 'HEAD' })).statusCode).toBe(302);
    });

    it('goes to HOME_URL when it is set', async () => {
      const { app } = await build({ HOME_URL: 'https://example.com/home?a=1' });
      const response = await clickFrom(app, '/');
      expect(response.statusCode).toBe(302);
      expect(response.headers['location']).toBe('https://example.com/home?a=1');
    });

    it('ignores Host and the forwarded host and protocol', async () => {
      const { app } = await build();
      const response = await clickFrom(app, '/', {
        headers: {
          host: 'evil.example',
          'x-forwarded-host': 'evil.example',
          'x-forwarded-proto': 'http',
        },
      });
      expect(response.headers['location']).toBe('/admin');
      expect(JSON.stringify(response.headers)).not.toContain('evil.example');
    });

    it.each(['/', '/robots.txt', '/favicon.ico'])(
      'carries the request id and the security headers at %s',
      async (url) => {
        const { app } = await build();
        const response = await clickFrom(app, url);
        expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
        expect(response.headers['content-security-policy']).toContain("default-src 'self'");
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
        expect(response.headers['set-cookie']).toBeUndefined();
      },
    );

    it('looks nothing up', async () => {
      const { app, findByKeyword } = await build();
      await clickFrom(app, '/');
      expect(findByKeyword).not.toHaveBeenCalled();
    });
  });

  describe('GET /robots.txt', () => {
    it.each(['/robots.txt', '/robots.txt?x=1'])('answers the fixed policy at %s', async (url) => {
      const { app, findByKeyword } = await build();
      const response = await clickFrom(app, url);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(response.headers['cache-control']).toBe('public, max-age=86400');
      expect(response.body).toBe('User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n');
      expect(findByKeyword).not.toHaveBeenCalled();
    });

    it('answers HEAD like GET without a body', async () => {
      const { app } = await build();
      const response = await clickFrom(app, '/robots.txt', { method: 'HEAD' });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('');
    });
  });

  describe('GET /favicon.ico', () => {
    it.each(['/favicon.ico', '/favicon.ico?v=2'])('answers the icon at %s', async (url) => {
      const { app, findByKeyword } = await build();
      const response = await clickFrom(app, url);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/x-icon');
      expect(response.headers['cache-control']).toBe('public, max-age=86400');
      expect(response.rawPayload.equals(icon)).toBe(true);
      expect(findByKeyword).not.toHaveBeenCalled();
    });

    it('answers the 404 page when the admin app is not built', async () => {
      const { app } = await build({}, false);
      const response = await clickFrom(app, '/favicon.ico');
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toMatch(/^text\/html/);
    });
  });

  describe('with the database stopped', () => {
    it('still answers /robots.txt, /favicon.ico, / and /healthz', async () => {
      const unreachable = createDatabase('postgres://127.0.0.1:1/unreachable');
      closers.push(() => unreachable.close());
      const built = await statsApp(unreachable.db, testConfig(), {
        webRoot,
        database: unreachable,
      });
      apps.push(built.app);
      expect((await clickFrom(built.app, '/robots.txt')).statusCode).toBe(200);
      expect((await clickFrom(built.app, '/favicon.ico')).statusCode).toBe(200);
      expect((await clickFrom(built.app, '/')).statusCode).toBe(302);
      const health = await clickFrom(built.app, '/healthz');
      // The database is down, so the health check says so; it is still answered.
      expect(health.statusCode).toBe(503);
      expect(health.json()).toMatchObject({ status: 'unavailable', database: 'unreachable' });
    });
  });

  describe('whatever PUBLIC_URL is', () => {
    it.each(['https://sho.rt', 'http://localhost:3000'])(
      'serves the same files at the root for %s',
      async (publicUrl) => {
        const { app } = await build({ PUBLIC_URL: publicUrl });
        const robots = await clickFrom(app, '/robots.txt');
        expect(robots.statusCode).toBe(200);
        expect(robots.body).toBe('User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n');
        const favicon = await clickFrom(app, '/favicon.ico');
        expect(favicon.statusCode).toBe(200);
        expect(favicon.rawPayload.equals(icon)).toBe(true);
      },
    );
  });

  describe('reserved words', () => {
    it.each([
      '/Admin',
      '/API',
      '/API/x',
      '/assets/x',
      '/healthz/x',
      '/setup',
      '/Setup',
      '/robots.TXT',
      '/favicon.ICO',
      '/.env',
      '/.well-known',
    ])('answers the 404 page for %s without a lookup', async (url) => {
      const { app, findByKeyword } = await build();
      const response = await clickFrom(app, url);
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toMatch(/^text\/html/);
      expect(findByKeyword, url).not.toHaveBeenCalled();
    });

    it('looks up a keyword that only starts like a reserved word', async () => {
      const { app, findByKeyword } = await build();
      await clickFrom(app, '/apiary');
      expect(findByKeyword).toHaveBeenCalledTimes(1);
    });
  });

  describe('routing order with every module registered', () => {
    it('leaves /admin, /api and /healthz to their modules and gives /assets to the 404 page', async () => {
      const { app, findByKeyword } = await build();
      const admin = await clickFrom(app, '/admin/');
      expect(admin.statusCode).toBe(200);
      expect(admin.body).toContain('<title>app</title>');
      const missingFile = await clickFrom(app, '/admin/nothing.js');
      expect(missingFile.statusCode).toBe(404);
      expect(missingFile.headers['content-type']).toMatch(/^text\/plain/);
      const api = await clickFrom(app, '/api/v1/links');
      expect(api.statusCode).toBe(401);
      expect(api.headers['content-type']).toMatch(/^application\/problem\+json/);
      const missingApi = await clickFrom(app, '/api/v1/nothing');
      expect(missingApi.statusCode).toBe(404);
      expect(missingApi.headers['content-type']).toMatch(/^application\/problem\+json/);
      const site = await clickFrom(app, '/api/v1/site');
      expect(site.statusCode).toBe(200);
      expect(site.headers['content-type']).toMatch(/^application\/json/);
      const health = await clickFrom(app, '/healthz');
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ status: 'ok' });
      const assets = await clickFrom(app, '/assets/x');
      expect(assets.statusCode).toBe(404);
      expect(assets.headers['content-type']).toMatch(/^text\/html/);
      expect(findByKeyword).not.toHaveBeenCalled();
    });

    it('has no install, upgrade, file or *.php route and no redirect to one', async () => {
      const { app } = await build();
      const routes = app.printRoutes({ commonPrefix: false });
      expect(routes).not.toMatch(/\.php/i);
      expect(routes).not.toMatch(/install|upgrade|maintenance/i);
      for (const url of ['/index.php', '/yourls-go.php', '/install', '/upgrade']) {
        const response = await clickFrom(app, url);
        expect(response.headers['location'], url).toBeUndefined();
        expect(response.statusCode, url).toBe(404);
      }
      // Under /admin the app shell answers; it too never redirects to an install page.
      const installPage = await clickFrom(app, '/admin/install.php');
      expect(installPage.headers['location']).toBeUndefined();
      // Fixed answers are the only root routes: nothing serves a file by path.
      expect(await clickFrom(app, '/index.html').then((r) => r.statusCode)).toBe(404);
      expect(await clickFrom(app, '/package.json').then((r) => r.statusCode)).toBe(404);
    });
  });
});
