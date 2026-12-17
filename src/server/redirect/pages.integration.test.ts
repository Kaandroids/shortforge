import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { clickFrom, expectNotFoundPage, statsApp, type StatsTestApp } from '../test/stats.js';

const actor = { id: 'operator', username: 'operator' };

describe.skipIf(skipWithoutDatabase)('the 404 and 503 pages against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await testDb.drop();
  });

  async function build(
    deps: Parameters<typeof statsApp>[2] = {},
    on: Db = db,
  ): Promise<StatsTestApp> {
    await db.execute(sql`DELETE FROM links`);
    const built = await statsApp(on, testConfig(), deps);
    apps.push(built.app);
    return built;
  }

  it.each([
    ['an unknown keyword', '/missing', 1],
    ['an unknown keyword with a query', '/missing?secret=zzz', 1],
    ['a space', '/a%20b', 0],
    ['101 characters', `/${'a'.repeat(101)}`, 0],
    ['a dotted name', '/.env', 0],
    ['another scheme', '/mailto:x@y.z', 0],
    ['a reserved word', '/setup', 0],
    ['a reserved word in other case', '/Admin', 0],
    ['a reserved prefix in other case', '/API/x', 0],
    ['a path under assets', '/assets/x', 0],
    ['a path under healthz', '/healthz/x', 0],
    ['a malformed percent-encoding', '/%zz', 0],
    ['a malformed percent-encoding at the end', '/abc%', 0],
    ['a double slash', '/abc//', 0],
  ])('answers %s with the 404 page', async (_name, path, lookups) => {
    const findByKeyword = vi.fn(() => Promise.resolve(undefined));
    const built = await build({ redirect: { findByKeyword } });
    expectNotFoundPage(await clickFrom(built.app, path));
    // Only a well-formed keyword is looked up; every other class is refused before the database.
    expect(findByKeyword).toHaveBeenCalledTimes(lookups);
  });

  it('answers a POST to a keyword with the same page', async () => {
    const built = await build();
    await built.links.createLink({ url: 'https://example.test/a', keyword: 'abc' }, { actor });
    expectNotFoundPage(await built.app.inject({ method: 'POST', url: '/abc' }));
  });

  it('holds nothing from the request and links to the root', async () => {
    const built = await build();
    const response = await clickFrom(built.app, '/Missing-Probe?token=zzz', {
      userAgent: 'probe-agent/1.0',
    });
    expect(response.body).not.toMatch(/probe|zzz|Missing/i);
    expect(response.body).not.toContain(String(response.headers['x-request-id']));
    expect(response.body).toContain('<a href="/">');
  });

  it('gives a lookup miss, a malformed path and a hidden `+` page the same header set, apart from the id and the date', async () => {
    const built = await build();
    const names = (headers: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(headers).filter(([name]) => !['x-request-id', 'date'].includes(name)),
      );
    const miss = await clickFrom(built.app, '/missing');
    for (const path of ['/a%20b', '/.env', '/Admin', '/%zz', '/assets/x', '/https:']) {
      const other = await clickFrom(built.app, path);
      expect(names(other.headers), path).toEqual(names(miss.headers));
      expect(other.headers['x-request-id']).not.toBe(miss.headers['x-request-id']);
    }
    // The hidden `+` page: with the page switched off, an existing keyword looks like a missing one.
    const hidden = await statsApp(db, testConfig({ PUBLIC_STATS: 'false' }));
    apps.push(hidden.app);
    await hidden.links.createLink({ url: 'https://example.test/', keyword: 'abc' }, { actor });
    for (const path of ['/abc+', '/abc+/', '/abc%2B', '/missing+']) {
      const other = await clickFrom(hidden.app, path);
      expect(names(other.headers), path).toEqual(names(miss.headers));
      expect(other.body, path).toBe(miss.body);
      expect(other.headers['x-request-id']).not.toBe(miss.headers['x-request-id']);
    }
  });

  it('answers a HEAD with the same status and headers and no body', async () => {
    const built = await build();
    const get = await clickFrom(built.app, '/missing');
    const head = await clickFrom(built.app, '/missing', { method: 'HEAD' });
    expect(head.statusCode).toBe(404);
    expect(head.body).toBe('');
    const same = (headers: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(headers).filter(
          ([name]) => !['x-request-id', 'date', 'content-length'].includes(name),
        ),
      );
    expect(same(head.headers)).toEqual(same(get.headers));
  });

  it('leaves /api/v1/%zz a Problem 400', async () => {
    const built = await build();
    const response = await clickFrom(built.app, '/api/v1/%zz');
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  it('answers 503 with the page when the database cannot be reached, showing the id of header and log', async () => {
    const closed = createDatabase('postgres://127.0.0.1:1/none');
    try {
      const built = await build({}, closed.db);
      const response = await clickFrom(built.app, '/abc');
      const id = String(response.headers['x-request-id']);
      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toBe(built.redirect.pages.unavailable(id));
      expect(response.body).toContain(`<code>${id}</code>`);
      expect(response.body).toContain('Temporarily unavailable');
      expect(built.lines.some((line) => line['requestId'] === id)).toBe(true);
    } finally {
      await closed.close();
    }
  }, 15_000);

  it('answers 503 with the page when a lookup passes its limit', async () => {
    const built = await build({
      redirect: { findByKeyword: () => new Promise(() => undefined), lookupTimeoutMs: 50 },
    });
    const response = await clickFrom(built.app, '/abc');
    expect(response.statusCode).toBe(503);
    expect(response.body).toBe(
      built.redirect.pages.unavailable(String(response.headers['x-request-id'])),
    );
  });

  it('answers an unexpected error with the 500 page, not the 503 page', async () => {
    const built = await build({
      redirect: { findByKeyword: () => Promise.reject(new Error('unexpected')) },
    });
    const response = await clickFrom(built.app, '/abc');
    expect(response.statusCode).toBe(500);
    expect(response.body).toContain('Something went wrong');
    expect(response.body).not.toContain('Temporarily unavailable');
    expect(response.headers['cache-control']).toBe('no-store');
    const id = String(response.headers['x-request-id']);
    expect(built.lines.some((line) => line['requestId'] === id && line['level'] === 50)).toBe(true);
  });
});
