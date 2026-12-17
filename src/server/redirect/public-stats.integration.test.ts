import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { clickFrom, statsApp, type StatsTestApp } from '../test/stats.js';

const actor = { id: 'operator', username: 'operator' };
const SHELL = '<!doctype html><title>shell</title><div id="root"></div>';

describe.skipIf(skipWithoutDatabase)('the + page and prefix shortening against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let webRoot: string;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    webRoot = mkdtempSync(join(tmpdir(), 'sf-plus-'));
    writeFileSync(join(webRoot, 'index.html'), SHELL);
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await testDb.drop();
    rmSync(webRoot, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
  });

  async function build(
    env: Record<string, string> = {},
    deps: Parameters<typeof statsApp>[2] = { webRoot },
  ): Promise<StatsTestApp> {
    const built = await statsApp(db, testConfig(env), deps);
    apps.push(built.app);
    await built.links.createLink({ url: 'https://example.test/page', keyword: 'abc' }, { actor });
    return built;
  }

  async function linkCount(): Promise<number> {
    const rows = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM links`);
    return Number(rows.rows[0]?.n);
  }

  async function clickCount(): Promise<number> {
    const rows = await db.execute<{ click_count: string }>(
      sql`SELECT click_count FROM links WHERE keyword = 'abc'`,
    );
    return Number(rows.rows[0]?.click_count);
  }

  describe('GET /{keyword}+', () => {
    it.each(['/abc+', '/abc+/', '/abc%2B', '/abc%2b/', '/abc+?x=1'])(
      'serves the app shell for an existing link at %s, without caching or indexing',
      async (path) => {
        const built = await build();
        const response = await clickFrom(built.app, path);
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe(SHELL);
        expect(response.headers['content-type']).toMatch(/^text\/html/);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['x-robots-tag']).toBe('noindex');
        expect(response.headers['set-cookie']).toBeUndefined();
      },
    );

    it('answers HEAD like GET without a body and records no click', async () => {
      const built = await build();
      const get = await clickFrom(built.app, '/abc+');
      const head = await clickFrom(built.app, '/abc+', { method: 'HEAD' });
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe('');
      expect(head.headers['cache-control']).toBe('no-store');
      expect(head.headers['x-robots-tag']).toBe('noindex');
      await built.redirect.clicksIdle();
      expect(get.statusCode).toBe(200);
      expect(await clickCount()).toBe(0);
    });

    it('is the same with no credential, a session cookie or a bad key, and sets no cookie', async () => {
      const built = await build();
      const bare = await clickFrom(built.app, '/abc+');
      const other = await clickFrom(built.app, '/abc+', {
        headers: { cookie: 'sf_session=nope', authorization: 'Bearer nope' },
      });
      expect(other.statusCode).toBe(bare.statusCode);
      expect(other.body).toBe(bare.body);
      expect(other.headers['set-cookie']).toBeUndefined();
    });

    it('answers a missing keyword with the same 404 page as /missing', async () => {
      const built = await build();
      const miss = await clickFrom(built.app, '/missing');
      const plus = await clickFrom(built.app, '/missing+');
      expect(plus.statusCode).toBe(404);
      expect(plus.body).toBe(miss.body);
    });

    it('answers PUBLIC_STATS=false with the 404 page of an unknown keyword and makes no lookup', async () => {
      const findByKeyword = vi.fn(() => Promise.resolve(undefined));
      const built = await build(
        { PUBLIC_STATS: 'false' },
        { webRoot, redirect: { findByKeyword } },
      );
      const miss = await clickFrom(built.app, '/missing');
      const hidden = await clickFrom(built.app, '/abc+');
      expect(findByKeyword).toHaveBeenCalledTimes(1);
      expect(hidden.statusCode).toBe(404);
      expect(hidden.body).toBe(miss.body);
      expect(hidden.headers['cache-control']).toBe('no-store');
      expect(hidden.headers['x-robots-tag']).toBeUndefined();
    });

    it('answers the 404 page when the admin app is not built', async () => {
      const built = await build({}, {});
      const response = await clickFrom(built.app, '/abc+');
      expect(response.statusCode).toBe(404);
      expect(response.body).toBe((await clickFrom(built.app, '/missing')).body);
    });

    it.each(['/abc+all', '/abc%2Ball', '/abc+/x', '/abc++'])(
      'answers %s with the 404 page and makes no lookup',
      async (path) => {
        const findByKeyword = vi.fn(() => Promise.resolve(undefined));
        const built = await build({}, { webRoot, redirect: { findByKeyword } });
        const response = await clickFrom(built.app, path);
        expect(response.statusCode).toBe(404);
        expect(findByKeyword).not.toHaveBeenCalled();
      },
    );

    it('has no aggregate route: /stats+ and /api/v1/stats+ are not served', async () => {
      const built = await build();
      expect((await clickFrom(built.app, '/stats+')).statusCode).toBe(404);
      expect((await clickFrom(built.app, '/abc+all')).statusCode).toBe(404);
    });
  });

  describe('prefix shortening', () => {
    it('answers 302 to PUBLIC_URL with the whole target, for a path and query string, and creates nothing', async () => {
      const built = await build({ PUBLIC_URL: 'https://sho.rt' });
      const before = await linkCount();
      const response = await clickFrom(built.app, '/https://example.com/x?a=1&b=2', {
        headers: { host: 'attacker.example' },
      });
      expect(response.statusCode).toBe(302);
      expect(response.headers['location']).toBe(
        'https://sho.rt/admin/new?url=https%3A%2F%2Fexample.com%2Fx%3Fa%3D1%26b%3D2',
      );
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers['x-robots-tag']).toBe('noindex');
      expect(response.body).toBe('');
      expect(await linkCount()).toBe(before);
    });

    it.each([
      ['/http://example.com/a', 'http%3A%2F%2Fexample.com%2Fa'],
      ['/HTTPS://example.com/a', 'https%3A%2F%2Fexample.com%2Fa'],
      ['/https:/example.com/a', 'https%3A%2F%2Fexample.com%2Fa'],
    ])('answers %s with a redirect', async (path, encoded) => {
      const built = await build();
      const response = await clickFrom(built.app, path);
      expect(response.statusCode).toBe(302);
      expect(response.headers['location']).toBe(`http://localhost:3000/admin/new?url=${encoded}`);
    });

    it.each(['/mailto:a@b.c', '/https:', '/https://', '/https:///x', '/ftp://example.com'])(
      'answers %s with the 404 page',
      async (path) => {
        const built = await build();
        const before = await linkCount();
        const miss = await clickFrom(built.app, '/missing');
        const response = await clickFrom(built.app, path);
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(miss.body);
        expect(await linkCount()).toBe(before);
      },
    );

    it('answers HEAD like GET, records no click and makes no lookup', async () => {
      const findByKeyword = vi.fn(() => Promise.resolve(undefined));
      const built = await build({}, { webRoot, redirect: { findByKeyword } });
      const get = await clickFrom(built.app, '/https://example.com/x');
      const head = await clickFrom(built.app, '/https://example.com/x', { method: 'HEAD' });
      expect(head.statusCode).toBe(302);
      expect(head.headers['location']).toBe(get.headers['location']);
      expect(findByKeyword).not.toHaveBeenCalled();
    });

    it('never logs the raw path or the target', async () => {
      const built = await build();
      await clickFrom(built.app, '/https://secret-target.example/private-path?token=probe987');
      await clickFrom(built.app, '/https://secret-target.example/private-path?token=probe987', {
        method: 'HEAD',
      });
      await clickFrom(built.app, '/mailto:probe987@secret-target.example');
      const log = JSON.stringify(built.lines);
      expect(log).toContain('"msg":"request"');
      for (const probe of ['secret-target', 'private-path', 'probe987', 'token=']) {
        expect(log).not.toContain(probe);
      }
      expect(
        built.lines.every((line) => line['route'] === null || line['route'] === undefined),
      ).toBe(true);
    });
  });

  describe('frame-ancestors', () => {
    it.each(['/abc', '/abc+', '/robots.txt', '/missing', '/https://example.com/x', '/healthz'])(
      'is in the policy of %s',
      async (path) => {
        const built = await build();
        const response = await clickFrom(built.app, path);
        expect(response.headers['content-security-policy'], path).toContain(
          "frame-ancestors 'none'",
        );
      },
    );
  });
});
