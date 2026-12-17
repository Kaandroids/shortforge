import { sql } from 'drizzle-orm';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { isPublicAddress } from './fetch-title/addresses.js';
import { createTitleFetcher } from './fetch-title/fetch.js';
import { createLinks } from './index.js';

const actor = { id: 'operator', username: 'operator' };

describe.skipIf(skipWithoutDatabase)('title fetching in createLink, against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let server: http.Server;
  let port: number;
  let hits: string[];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    setLogger(captureLogger().logger);
    server = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<title>Fetched &amp; found</title>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.close();
    await testDb.drop();
  });
  beforeEach(async () => {
    hits = [];
    await db.execute(sql`DELETE FROM links`);
  });
  afterEach(() => {
    setLogger(captureLogger().logger);
  });

  /** The application's own wiring: no `fetchTitle` given, so the guarded fetch is the default. */
  const production = () =>
    createLinks({ db, config: testConfig(), ownAddresses: () => Promise.resolve([]) });

  /** The guarded fetcher, with a policy that lets the local server play a public site. */
  const lenient = (extra: { ALLOW_DUPLICATE_URLS?: string } = {}) =>
    createLinks({
      db,
      config: testConfig(extra),
      ownAddresses: () => Promise.resolve([]),
      fetchTitle: createTitleFetcher({
        ownAddresses: () => Promise.resolve([]),
        isPublicAddress: (address) => address === '127.0.0.1' || isPublicAddress(address),
        ports: [port],
      }),
    });

  it('the default fetcher never calls a server on a loopback address: the URL becomes the title', async () => {
    const url = `http://127.0.0.1:${port}/page`;
    const { link } = await production().createLink({ url, keyword: 'local' }, { actor });
    expect(link.title).toBe(url);
    expect(hits).toEqual([]);
  });

  it('the default fetcher refuses private literals and gives null with skipTitleFetch', async () => {
    const l = production();
    const urls = [
      'http://10.0.0.1/a',
      'http://192.168.1.1/b',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/c',
      'http://[::ffff:7f00:1]/d',
      'http://[64:ff9b::7f00:1]/e',
    ];
    for (const [index, url] of urls.entries()) {
      const { link } = await l.createLink({ url, keyword: `p${index}` }, { actor });
      expect(link.title, url).toBe(url);
    }
    const { link } = await l.createLink(
      { url: 'http://10.0.0.1/skip', keyword: 'skip' },
      { actor, skipTitleFetch: true },
    );
    expect(link.title).toBeNull();
  });

  it('stores the fetched, cleaned title when the address passes', async () => {
    const { link } = await lenient().createLink(
      { url: `http://127.0.0.1:${port}/page`, keyword: 'found' },
      { actor },
    );
    expect(link.title).toBe('Fetched & found');
    expect(hits).toEqual(['/page']);
  });

  it('does not fetch when the caller gives a title or skips the fetch', async () => {
    const l = lenient();
    const given = await l.createLink(
      { url: `http://127.0.0.1:${port}/a`, keyword: 'given', title: 'Mine' },
      { actor },
    );
    expect(given.link.title).toBe('Mine');
    const skipped = await l.createLink(
      { url: `http://127.0.0.1:${port}/b`, keyword: 'skipped' },
      { actor, skipTitleFetch: true },
    );
    expect(skipped.link.title).toBeNull();
    expect(hits).toEqual([]);
  });

  it('makes no outbound request for a refused creation', async () => {
    const l = lenient();
    await l.createLink({ url: 'https://e.co/first', keyword: 'taken' }, { actor });
    const url = `http://127.0.0.1:${port}/never`;
    await expect(l.createLink({ url, keyword: 'taken' }, { actor })).rejects.toMatchObject({
      code: 'keyword_taken',
    });
    await expect(l.createLink({ url, keyword: 'Admin' }, { actor })).rejects.toMatchObject({
      code: 'keyword_reserved',
    });
    await expect(l.createLink({ url, keyword: 'a b' }, { actor })).rejects.toMatchObject({
      code: 'keyword_invalid',
    });
    await expect(
      l.createLink({ url: `ftp://127.0.0.1:${port}/never`, keyword: 'x' }, { actor }),
    ).rejects.toMatchObject({ code: 'url_scheme' });
    // An existing URL answers without a fetch (duplicates off).
    await l.createLink({ url: `${url}-once`, keyword: 'once', title: 'T' }, { actor });
    const again = await l.createLink({ url: `${url}-once` }, { actor });
    expect(again.outcome).toBe('existing');
    expect(hits).toEqual([]);
  });
});
