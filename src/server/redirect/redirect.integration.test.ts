import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getLinkTotals } from '../links/index.js';
import { createDatabase, runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { FIXTURE_ADDRESSES } from '../test/mmdb.js';
import {
  clickFrom,
  expectNoTrace,
  expectRedirect,
  statsApp,
  type StatsTestApp,
} from '../test/stats.js';

const actor = { id: 'operator', username: 'operator' };

describe.skipIf(skipWithoutDatabase)('the redirect route against PostgreSQL', () => {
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
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });

  async function build(
    env: Record<string, string> = {},
    deps: Parameters<typeof statsApp>[2] = {},
    on: Db = db,
  ): Promise<StatsTestApp> {
    const built = await statsApp(on, testConfig(env), deps);
    apps.push(built.app);
    return built;
  }

  async function addLink(built: StatsTestApp, keyword: string, url: string) {
    const { link } = await built.links.createLink({ url, keyword }, { actor });
    return link;
  }

  async function clickCount(keyword: string): Promise<number> {
    const rows = await db.execute<{ click_count: string }>(
      sql`SELECT click_count FROM links WHERE keyword = ${keyword}`,
    );
    return Number(rows.rows[0]?.click_count);
  }

  async function events(): Promise<
    { link_id: string; country: string | null; browser: string | null }[]
  > {
    const rows = await db.execute<{
      link_id: string;
      country: string | null;
      browser: string | null;
    }>(sql`SELECT link_id, country, browser FROM click_events ORDER BY id`);
    return rows.rows;
  }

  describe('the answer', () => {
    it('answers 302 with the long URL, no caching, no indexing and an empty body', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page?a=1#frag');
      const response = await clickFrom(built.app, '/abc');
      expectRedirect(response, 'https://example.test/page?a=1#frag');
      expect(response.headers['content-length']).toBe('0');
      expect(response.headers['x-request-id']).toBeDefined();
      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    });

    it('sends the ASCII form of the URL, never the stored text', async () => {
      const built = await build();
      await addLink(built, 'euro', 'https://example.test/€uro');
      await addLink(built, 'cjk', 'https://例え.テスト/');
      expectRedirect(await clickFrom(built.app, '/euro'), 'https://example.test/%E2%82%ACuro');
      expectRedirect(await clickFrom(built.app, '/cjk'), 'https://xn--r8jz45g.xn--zckzah/');
    });

    it('treats Abc and abc as two links, each with its own URL and its own count', async () => {
      const built = await build();
      await addLink(built, 'Abc', 'https://example.test/upper');
      await addLink(built, 'abc', 'https://example.test/lower');
      expectRedirect(await clickFrom(built.app, '/Abc'), 'https://example.test/upper');
      expectRedirect(await clickFrom(built.app, '/abc'), 'https://example.test/lower');
      expect((await clickFrom(built.app, '/ABC')).statusCode).toBe(404);
      await built.redirect.clicksIdle();
      expect(await clickCount('Abc')).toBe(1);
      expect(await clickCount('abc')).toBe(1);
    });

    it('redirects /abc/ and /abc?x=1 exactly like /abc, without carrying the query on', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      for (const path of ['/abc', '/abc/', '/abc?x=1', '/abc/?x=1&y=%zz']) {
        expectRedirect(await clickFrom(built.app, path), 'https://example.test/page');
      }
    });

    it('answers the same for a request with no credential, a cookie, a key or a revoked key', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      const plain = await clickFrom(built.app, '/abc');
      for (const headers of <Record<string, string>[]>[
        { cookie: 'sf_session=not-a-session' },
        { authorization: 'Bearer sf_not-a-key' },
        { authorization: 'Bearer revoked', cookie: 'sf_session=expired' },
      ]) {
        const response = await clickFrom(built.app, '/abc', { headers });
        expectRedirect(response, 'https://example.test/page');
        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.headers['cache-control']).toBe(plain.headers['cache-control']);
      }
    });

    it('redirects to the stored URL over plain HTTP when PUBLIC_URL is https', async () => {
      const built = await build({ PUBLIC_URL: 'https://sho.rt' });
      await addLink(built, 'abc', 'http://example.test/plain');
      const response = await clickFrom(built.app, '/abc');
      expectRedirect(response, 'http://example.test/plain');
      expect(response.headers['strict-transport-security']).toBeDefined();
    });

    it('answers HEAD with the status and headers of GET, no body and no click', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      const get = await clickFrom(built.app, '/abc');
      await built.redirect.clicksIdle();
      expect(await clickCount('abc')).toBe(1);
      const head = await clickFrom(built.app, '/abc', { method: 'HEAD' });
      await built.redirect.clicksIdle();
      expect(head.statusCode).toBe(get.statusCode);
      expect(head.body).toBe('');
      for (const name of ['location', 'cache-control', 'x-robots-tag', 'content-length']) {
        expect(head.headers[name], name).toBe(get.headers[name]);
      }
      expect(await clickCount('abc')).toBe(1);
      expect(await events()).toHaveLength(1);
    });
  });

  describe('the 404 page', () => {
    it('answers an unknown keyword with a bare page that holds nothing of the request', async () => {
      const built = await build();
      const response = await clickFrom(built.app, '/missing-one?secret=zzz');
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toMatch(/^text\/html/);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-request-id']).toBeDefined();
      expect(response.body).not.toContain('missing-one');
      expect(response.body).not.toContain('zzz');
      expect(response.body).not.toContain(String(response.headers['x-request-id']));
      await built.redirect.clicksIdle();
      expect(await events()).toEqual([]);
    });

    it('gives every kind of miss the same bytes, with no lookup for a malformed path', async () => {
      let lookups = 0;
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: () => {
              lookups += 1;
              return Promise.resolve(undefined);
            },
          },
        },
      );
      const unknown = await clickFrom(built.app, '/unknown');
      expect(lookups).toBe(1);
      for (const path of [
        '/a%20b',
        '/.env',
        '/Admin',
        '/API/x',
        '/assets/x',
        '/healthz/x',
        '/mailto:a@b.c',
        '/yourls-go.php?id=abc',
        '/yourls-infos.php',
        `/${'a'.repeat(101)}`,
        '/abc//',
      ]) {
        const response = await clickFrom(built.app, path);
        expect(response.statusCode, path).toBe(404);
        expect(response.body, path).toBe(unknown.body);
      }
      // None of the others reaches a lookup.
      expect(lookups).toBe(1);
    });

    it('leaves other methods and the API to their own answers', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      const post = await built.app.inject({ method: 'POST', url: '/abc' });
      expect(post.statusCode).toBe(404);
      await built.redirect.clicksIdle();
      expect(await clickCount('abc')).toBe(0);
      const session = await built.app.inject({ method: 'GET', url: '/api/v1/session' });
      expect(session.statusCode).toBe(405);
      expect(session.headers['content-type']).toMatch(/^application\/problem\+json/);
      const nothing = await built.app.inject({ method: 'GET', url: '/api/v1/nope' });
      expect(nothing.statusCode).toBe(404);
      expect(nothing.headers['content-type']).toMatch(/^application\/problem\+json/);
    });
  });

  describe('recording the click', () => {
    it('raises click_count by one after a GET, and changes no count for an unknown keyword', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      await addLink(built, 'other', 'https://example.test/other');
      await clickFrom(built.app, '/abc');
      await clickFrom(built.app, '/nope');
      await built.redirect.clicksIdle();
      expect(await clickCount('abc')).toBe(1);
      expect(await clickCount('other')).toBe(0);
      const totals = await getLinkTotals(db);
      expect(totals.clicks).toBe(1);
      expect(await events()).toHaveLength(1);
    });

    it('lowers the overall click total when a link with clicks is deleted', async () => {
      const built = await build();
      const first = await addLink(built, 'abc', 'https://example.test/page');
      await addLink(built, 'other', 'https://example.test/other');
      for (const address of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
        await clickFrom(built.app, '/abc', { remoteAddress: address });
      }
      await clickFrom(built.app, '/other');
      await built.redirect.clicksIdle();
      expect((await getLinkTotals(db)).clicks).toBe(4);
      await built.links.deleteLink(first.id, { actor });
      expect((await getLinkTotals(db)).clicks).toBe(1);
    });

    it('records the country of the connection address, and none for a private one', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      await clickFrom(built.app, '/abc', { remoteAddress: FIXTURE_ADDRESSES.gb });
      await clickFrom(built.app, '/abc', { remoteAddress: '10.1.2.3' });
      await clickFrom(built.app, '/abc', { remoteAddress: '127.0.0.1' });
      await built.redirect.clicksIdle();
      // Clicks are recorded after the answer, so the rows may land in any order.
      const countries = (await events()).map((row) => row.country);
      expect(countries.filter((country) => country === 'GB')).toHaveLength(1);
      expect(countries.filter((country) => country === null)).toHaveLength(2);
      expect(countries).toHaveLength(3);
    });

    it('ignores X-Forwarded-For from a connection outside TRUST_PROXY, and CF-IPCountry always', async () => {
      const built = await build({ TRUST_PROXY: '10.0.0.0/8' });
      await addLink(built, 'abc', 'https://example.test/page');
      // An untrusted peer: the header is ignored, so the address has no country.
      const response = await clickFrom(built.app, '/abc', {
        remoteAddress: '192.0.2.50',
        forwardedFor: FIXTURE_ADDRESSES.gb,
        headers: { 'cf-ipcountry': 'JP' },
      });
      expectRedirect(response, 'https://example.test/page');
      await built.redirect.clicksIdle();
      expect((await events()).map((row) => row.country)).toEqual([null]);
    });

    it('reads the first untrusted address from the right when the peer is a listed proxy', async () => {
      const built = await build({ TRUST_PROXY: '10.0.0.0/8' });
      await addLink(built, 'abc', 'https://example.test/page');
      await clickFrom(built.app, '/abc', {
        remoteAddress: '10.1.2.3',
        forwardedFor: FIXTURE_ADDRESSES.gb,
        headers: { 'cf-ipcountry': 'JP' },
      });
      // A forged left-hand entry is not believed: the one next to the trusted proxy decides.
      await clickFrom(built.app, '/abc', {
        remoteAddress: '10.1.2.3',
        forwardedFor: `${FIXTURE_ADDRESSES.us}, ${FIXTURE_ADDRESSES.gb}, 10.9.9.9`,
      });
      await built.redirect.clicksIdle();
      expect((await events()).map((row) => row.country)).toEqual(['GB', 'GB']);
    });

    it('still redirects, with an empty country, for a malformed or unknown client address', async () => {
      const built = await build({ TRUST_PROXY: '10.0.0.0/8' });
      await addLink(built, 'abc', 'https://example.test/page');
      for (const forwardedFor of ['not-an-ip', 'fe80::1%eth0', '', '999.1.1.1', '10.0.0.7']) {
        const response = await clickFrom(built.app, '/abc', {
          remoteAddress: '10.1.2.3',
          forwardedFor,
        });
        expectRedirect(response, 'https://example.test/page');
      }
      await built.redirect.clicksIdle();
      const rows = await events();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.country === null)).toBe(true);
    });

    it('records the coarse fields of the user agent', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      await clickFrom(built.app, '/abc', {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
      });
      await built.redirect.clicksIdle();
      expect((await events()).map((row) => row.browser)).toEqual(['Firefox']);
    });

    it('still redirects when recordClick throws, writes nothing, and logs the keyword and link id only', async () => {
      const built = await build();
      const link = await addLink(built, 'abc', 'https://example.test/secret-path?token=abc');
      // The failure comes from the database, after the first of the three writes.
      await db.execute(sql`
        CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'refused'; END $$`);
      await db.execute(sql`
        CREATE TRIGGER refuse BEFORE INSERT ON click_events
        FOR EACH ROW EXECUTE FUNCTION refuse_events()`);
      try {
        const response = await clickFrom(built.app, '/abc', {
          remoteAddress: FIXTURE_ADDRESSES.gb,
          userAgent: 'Probe-Agent/9.9',
          referrer: 'https://referrer.example/private-path',
        });
        expectRedirect(response, 'https://example.test/secret-path?token=abc');
        await built.redirect.clicksIdle();
      } finally {
        await db.execute(sql`DROP TRIGGER refuse ON click_events`);
        await db.execute(sql`DROP FUNCTION refuse_events()`);
      }
      expect(await clickCount('abc')).toBe(0);
      expect(await events()).toEqual([]);
      const days = await db.execute(sql`SELECT * FROM click_daily`);
      expect(days.rows).toEqual([]);
      const failed = built.lines.filter((line) => line['msg'] === 'click.failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ level: 50, keyword: 'abc', linkId: link.id });
      // The long URL is the link's own data; the log and the click tables hold none of the request.
      await expectNoTrace(db, built.lines, [FIXTURE_ADDRESSES.gb, 'Probe-Agent', 'private-path']);
      const logged = JSON.stringify(built.lines);
      expect(logged).not.toContain('secret-path');
      expect(logged).not.toContain('token=abc');
    });

    it('also survives a recordClick that throws before touching the database', async () => {
      const built = await build(
        {},
        {
          clicks: {
            deriveClickFields: () => ({
              country: null,
              referrerHost: null,
              browser: null,
              os: null,
              device: null,
            }),
            recordClick: () => Promise.reject(new Error('down')),
          },
        },
      );
      await addLink(built, 'abc', 'https://example.test/page');
      expectRedirect(await clickFrom(built.app, '/abc'), 'https://example.test/page');
      await built.redirect.clicksIdle();
      expect(built.lines.filter((line) => line['msg'] === 'click.failed')).toHaveLength(1);
    });

    it('records at most 10 clicks a minute for one address and link, still redirecting', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://example.test/page');
      await addLink(built, 'other', 'https://example.test/other');
      for (let n = 0; n < 11; n += 1) {
        expectRedirect(await clickFrom(built.app, '/abc'), 'https://example.test/page');
      }
      // Another address, and another link, are counted on their own.
      await clickFrom(built.app, '/abc', { remoteAddress: '198.51.100.99' });
      await clickFrom(built.app, '/other');
      await built.redirect.clicksIdle();
      expect(await clickCount('abc')).toBe(11);
      expect(await clickCount('other')).toBe(1);
    });

    it('drops a click without deriving its fields when the queue is full', async () => {
      let derived = 0;
      const release: (() => void)[] = [];
      const built = await build(
        {},
        {
          redirect: { maxConcurrentWrites: 1, maxQueuedClicks: 1 },
          clicks: {
            deriveClickFields: () => {
              derived += 1;
              return { country: null, referrerHost: null, browser: null, os: null, device: null };
            },
            recordClick: () =>
              new Promise<boolean>((resolve) => {
                release.push(() => resolve(true));
              }),
          },
        },
      );
      await addLink(built, 'abc', 'https://example.test/page');
      for (let n = 1; n <= 5; n += 1) {
        await clickFrom(built.app, '/abc', { remoteAddress: `198.51.100.${n}` });
      }
      await new Promise((resolve) => setImmediate(resolve));
      // One click is being written, one waits; the other three were refused before deriving.
      expect(derived).toBe(2);
      // Finishing the running write starts the waiting one.
      for (let round = 0; round < 3; round += 1) {
        while (release.length > 0) release.shift()?.();
        await new Promise((resolve) => setImmediate(resolve));
      }
      await built.redirect.clicksIdle();
    });
  });

  describe('the log', () => {
    it('keeps route null and holds no path, query, address, user agent or URL', async () => {
      const built = await build();
      await addLink(built, 'abc', 'https://target.example/long-path?q=1');
      await clickFrom(built.app, '/abc?utm=tracker', {
        remoteAddress: FIXTURE_ADDRESSES.gb,
        userAgent: 'Probe-Agent/9.9',
        referrer: 'https://referrer.example/private-path',
      });
      await clickFrom(built.app, '/https://secret.example/x?token=abc', {
        remoteAddress: FIXTURE_ADDRESSES.gb,
        userAgent: 'Probe-Agent/9.9',
      });
      await built.redirect.clicksIdle();
      const requestLines = built.lines.filter((line) => line['msg'] === 'request');
      expect(requestLines).toHaveLength(2);
      for (const line of requestLines) expect(line['route']).toBeNull();
      await expectNoTrace(db, built.lines, [
        'secret.example',
        'token',
        'tracker',
        FIXTURE_ADDRESSES.gb,
        'Probe-Agent',
        'private-path',
      ]);
      // The link's own URL is stored, but never logged, and neither is the path asked for.
      const logged = JSON.stringify(built.lines);
      expect(logged).not.toContain('target.example');
      expect(logged).not.toContain('/abc');
    });
  });

  describe('time limits', () => {
    it('answers the 503 page when a lookup never answers, within the limit', async () => {
      const built = await build(
        {},
        {
          redirect: { findByKeyword: () => new Promise(() => undefined), lookupTimeoutMs: 50 },
        },
      );
      const started = performance.now();
      const response = await clickFrom(built.app, '/abc');
      expect(performance.now() - started).toBeLessThan(1000);
      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toMatch(/^text\/html/);
      await built.redirect.clicksIdle();
      expect(await events()).toEqual([]);
    });

    it('answers the 503 page at once to a flood of keywords once the waiting list is full', async () => {
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: () => new Promise(() => undefined),
            lookupTimeoutMs: 400,
            maxConcurrentLookups: 2,
            maxQueuedLookups: 2,
          },
        },
      );
      const started = performance.now();
      const paths = Array.from({ length: 20 }, (_, n) => `/flood${String(n)}`);
      const timed = paths.map(async (path) => {
        const response = await clickFrom(built.app, path);
        return { response, tookMs: performance.now() - started };
      });
      const answers = await Promise.all(timed);
      for (const { response } of answers) {
        expect(response.statusCode).toBe(503);
        expect(response.headers['content-type']).toMatch(/^text\/html/);
      }
      // Two lookups ran and two waited until their limit; the other sixteen were refused at once.
      const fast = answers.filter(({ tookMs }) => tookMs < 300);
      expect(fast).toHaveLength(16);
    });

    it('lets a lookup wait for a place instead of answering 503 at the cap', async () => {
      let open = 0;
      const ends: (() => void)[] = [];
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: async () => {
              open += 1;
              await new Promise<void>((resolve) => ends.push(resolve));
              open -= 1;
              return undefined;
            },
            maxConcurrentLookups: 2,
          },
        },
      );
      const answers = ['/abc', '/abd', '/abe'].map((path) => clickFrom(built.app, path));
      await expect.poll(() => open).toBe(2);
      // The third waits; as the first query ends it takes the place.
      ends.shift()?.();
      await expect.poll(() => ends.length).toBe(2);
      expect(open).toBe(2);
      for (const end of ends.splice(0)) end();
      for (const response of await Promise.all(answers)) expect(response.statusCode).toBe(404);
    });

    it('takes a visitor who disconnects over a real connection off the waiting list', async () => {
      const started: string[] = [];
      const ends: (() => void)[] = [];
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: async (_on, keyword) => {
              started.push(keyword);
              await new Promise<void>((resolve) => ends.push(resolve));
              return undefined;
            },
            maxConcurrentLookups: 1,
          },
        },
      );
      await built.app.listen({ port: 0, host: '127.0.0.1' });
      const address = built.app.server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const get = (path: string) => {
        const outgoing = httpRequest({ host: '127.0.0.1', port, path, agent: false });
        const answer = new Promise<number | undefined>((resolve) => {
          outgoing.on('response', (response) => {
            response.resume();
            resolve(response.statusCode);
          });
          outgoing.on('error', () => resolve(undefined));
        });
        outgoing.end();
        return { outgoing, answer };
      };
      const first = get('/held');
      await expect.poll(() => started).toEqual(['held']);
      const leaving = get('/gone');
      const staying = get('/stays');
      // Let both requests reach the waiting list, then close one connection.
      await new Promise((resolve) => setTimeout(resolve, 100));
      leaving.outgoing.destroy();
      await leaving.answer;
      await new Promise((resolve) => setTimeout(resolve, 100));
      ends.shift()?.();
      await expect.poll(() => started).toEqual(['held', 'stays']);
      ends.shift()?.();
      expect(await first.answer).toBe(404);
      expect(await staying.answer).toBe(404);
    });

    it('keeps one listener per request, not per connection, for pipelined requests', async () => {
      const started: string[] = [];
      const ends: (() => void)[] = [];
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: async (_on, keyword) => {
              started.push(keyword);
              await new Promise<void>((resolve) => ends.push(resolve));
              return undefined;
            },
            maxConcurrentLookups: 1,
          },
        },
      );
      const warnings: Error[] = [];
      const onWarning = (warning: Error) => warnings.push(warning);
      process.on('warning', onWarning);
      try {
        let accepted: Socket | undefined;
        built.app.server.on('connection', (socket: Socket) => (accepted = socket));
        await built.app.listen({ port: 0, host: '127.0.0.1' });
        const address = built.app.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;
        const keywords = Array.from({ length: 12 }, (_, n) => `pipe${String(n)}`);
        let received = '';
        const client = connect(port, '127.0.0.1');
        client.setEncoding('utf8');
        client.on('data', (chunk: string) => (received += chunk));
        await new Promise<void>((resolve) => client.once('connect', resolve));
        client.write(keywords.map((k) => `GET /${k} HTTP/1.1\r\nHost: x\r\n\r\n`).join(''));
        await expect.poll(() => started).toEqual(['pipe0']);
        // Every request is in, eleven of them waiting for the one place.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(accepted?.listenerCount('close')).toBeLessThan(10);
        while (started.length < keywords.length || ends.length > 0) {
          await expect.poll(() => ends.length).toBeGreaterThan(0);
          ends.shift()?.();
        }
        await expect.poll(() => received.match(/HTTP\/1\.1 404/g)?.length ?? 0).toBe(12);
        expect(started).toEqual(keywords);
        client.destroy();
        expect(warnings.filter((w) => w.name === 'MaxListenersExceededWarning')).toEqual([]);
      } finally {
        process.off('warning', onWarning);
      }
    });

    it('answers 503 when the database cannot be reached', async () => {
      const closed = createDatabase('postgres://127.0.0.1:1/none');
      try {
        const built = await build({}, {}, closed.db);
        const response = await clickFrom(built.app, '/abc');
        expect(response.statusCode).toBe(503);
        expect(response.headers['content-type']).toMatch(/^text\/html/);
        expect(response.body).toContain(String(response.headers['x-request-id']));
      } finally {
        await closed.close();
      }
    }, 15_000);

    it('recovers after ten lookups that hang: the statement timeout gives the connections back', async () => {
      let hang = true;
      const built = await build(
        {},
        {
          redirect: {
            findByKeyword: async (on, keyword) => {
              if (hang) {
                await on.execute(sql`SELECT pg_sleep(30)`);
                return undefined;
              }
              const rows = await on.execute<{ id: string; url: string }>(
                sql`SELECT id, url FROM links WHERE keyword = ${keyword}`,
              );
              const row = rows.rows[0];
              return row === undefined ? undefined : { id: Number(row.id), url: row.url };
            },
          },
        },
      );
      await addLink(built, 'abc', 'https://example.test/page');
      const started = performance.now();
      const hung = await Promise.all(
        Array.from({ length: 10 }, () => clickFrom(built.app, '/abc')),
      );
      // The visitor's wait ends at the client-side limit, long before the statement timeout.
      expect(performance.now() - started).toBeLessThan(4500);
      expect(hung.map((response) => response.statusCode)).toEqual(Array<number>(10).fill(503));
      // Every connection is busy until the server ends its statement at 5 seconds.
      const pool = testDb.database.pool;
      const deadline = Date.now() + 10_000;
      while (pool.idleCount < pool.totalCount && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      hang = false;
      const answered = performance.now();
      expectRedirect(await clickFrom(built.app, '/abc'), 'https://example.test/page');
      expect(performance.now() - answered).toBeLessThan(1000);
      await built.redirect.clicksIdle();
      expect(pool.idleCount).toBe(pool.totalCount);
    }, 30_000);
  });

  describe('settings', () => {
    it('reads no setting for a redirect, a miss or /healthz', async () => {
      const built = await build({}, { database: testDb.database });
      await addLink(built, 'abc', 'https://example.test/page');
      // Every statement of every pool client, whoever sends it.
      const statements: string[] = [];
      const client = pg.Client.prototype as unknown as {
        query: (this: unknown, ...args: unknown[]) => unknown;
      };
      const original = client.query;
      client.query = function (this: unknown, ...args: unknown[]) {
        const first = args[0];
        statements.push(
          typeof first === 'string' ? first : ((first as { text?: string }).text ?? ''),
        );
        return original.apply(this, args);
      };
      try {
        expectRedirect(await clickFrom(built.app, '/abc'), 'https://example.test/page');
        expect((await clickFrom(built.app, '/nobody-here')).statusCode).toBe(404);
        expect((await built.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
        await built.redirect.clicksIdle();
      } finally {
        client.query = original;
      }
      // The spy saw the lookups, the click and the health check, and none of them read settings.
      expect(statements.some((text) => /\blinks\b/.test(text))).toBe(true);
      expect(statements.some((text) => /\bclick_events\b/.test(text))).toBe(true);
      expect(statements).toContain('SELECT 1');
      expect(statements.filter((text) => /settings/i.test(text))).toEqual([]);
    });
  });
});
