import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkPageSchema, linkSchema } from '../shared/links.js';
import { overallStatsSchema } from '../shared/stats.js';
import { expectContract } from './test/contract.js';
import { skipWithoutDatabase } from './test/database.js';
import { expectNotFoundPage } from './test/stats.js';
import {
  CASES,
  runCase,
  SWEEP_ADDRESS,
  SWEEP_FORWARDED,
  SweepWorld,
  UNKNOWN_LINK_ID,
  type Sender,
  type SweepRequest,
} from './test/sweep.js';

// The YOURLS behaviours that Shortforge replaces or does not have: no `format`, `callback`,
// `jsonp` or `action`, no credentials in the URL, no version route, no plugin hook, no address
// in any answer; and the replacements that the mapping document names. Every request comes from
// one address behind one forwarded address, and neither may appear in any answer.

const CREDENTIAL_DETAIL = 'API keys and credentials are accepted only in the Authorization header';

interface Operation {
  key: string;
  method: SweepRequest['method'];
  path: string;
  sender: Sender;
}

/** A path with its placeholders filled in. */
function concretePath(path: string): string {
  const id = path.startsWith('/links') ? String(UNKNOWN_LINK_ID) : randomUUID();
  return path.replace('{id}', id).replace('{keyword}', 'alpha');
}

/** Every name that an object of the OpenAPI document gives a property, parameter or header. */
function namesIn(value: unknown, names: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) namesIn(item, names);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'properties' && typeof inner === 'object' && inner !== null) {
        for (const name of Object.keys(inner as object)) names.add(name);
      }
      if (key === 'required' && Array.isArray(inner)) {
        for (const name of inner) if (typeof name === 'string') names.add(name);
      }
      if (key === 'name' && typeof inner === 'string') names.add(inner);
      namesIn(inner, names);
    }
  }
  return names;
}

/** A name that could hold a client address: starts or ends with `ip`, or says address or forwarded. */
const ADDRESS_NAME = /^ip|ip$|address|forwarded/i;
/** Names that match by spelling and hold no client address. */
const NOT_AN_ADDRESS: readonly string[] = [];

describe.skipIf(skipWithoutDatabase)('the absence of the YOURLS formats and calls', () => {
  let main: SweepWorld;
  let setup: SweepWorld;
  let document: { paths: Record<string, Record<string, unknown>> };
  let operations: Operation[];

  beforeAll(async () => {
    main = await SweepWorld.create('main');
    setup = await SweepWorld.create('setup');
    const response = await main.send('none', { method: 'GET', path: '/openapi.json' });
    document = response.json<typeof document>();
    operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.keys(item).map((method) => {
        const key = `${method.toUpperCase()} ${path}`;
        return {
          key,
          method: method.toUpperCase() as SweepRequest['method'],
          path,
          sender: CASES[key]?.as ?? 'key',
        };
      }),
    );
  });
  afterAll(async () => {
    await main.close();
    await setup.close();
  });

  describe('query parameters', () => {
    const reads = (): Operation[] => operations.filter((operation) => operation.method === 'GET');

    it('refuses format, callback, jsonp and action on every GET operation as an unknown parameter', async () => {
      expect(reads().length).toBeGreaterThan(10);
      for (const operation of reads()) {
        for (const query of ['format=json', 'callback=f', 'jsonp=f', 'action=shorturl']) {
          const answer = await main.send(operation.sender, {
            method: 'GET',
            path: `${concretePath(operation.path)}?${query}`,
          });
          const problem = expectContract(answer, 400);
          expect(problem.type, `${operation.key} ?${query}`).toBe(
            'urn:shortforge:problem:validation',
          );
          expect(problem.errors?.[0]?.field, `${operation.key} ?${query}`).toMatch(/^query/);
        }
      }
    });

    it('refuses username, password and signature in the URL before authentication', async () => {
      for (const operation of reads()) {
        for (const query of ['username=a', 'password=b', 'signature=c']) {
          for (const sender of [operation.sender, 'none' as const]) {
            const answer = await main.send(sender, {
              method: 'GET',
              path: `${concretePath(operation.path)}?${query}`,
            });
            const problem = expectContract(answer, 400);
            expect(problem.detail, `${operation.key} ?${query}`).toBe(CREDENTIAL_DETAIL);
          }
        }
      }
    });

    it('refuses a credential in the URL of an operation that changes something', async () => {
      for (const query of ['api_key=x', 'token=x', 'password=b']) {
        const answer = await main.send('key', {
          method: 'POST',
          path: `/links?${query}`,
          payload: { url: 'https://example.test/never' },
        });
        const problem = expectContract(answer, 400);
        expect(problem.detail, query).toBe(CREDENTIAL_DETAIL);
      }
    });

    it('refuses a key-shaped value in an innocent parameter and never sends it back', async () => {
      const value = `sf_${'A1b2C3d4E5'.repeat(5).slice(0, 43)}`;
      expect(value).toHaveLength(46);
      const requests: SweepRequest[] = [
        ...reads().map((operation) => ({
          method: 'GET' as const,
          path: `${concretePath(operation.path)}?note=${value}`,
        })),
        {
          method: 'POST',
          path: `/links?note=${value}`,
          payload: { url: 'https://example.test/n' },
        },
      ];
      for (const request of requests) {
        const answer = await main.send('key', request);
        const problem = expectContract(answer, 400);
        expect(problem.detail, request.path).toBe(CREDENTIAL_DETAIL);
        expect(answer.body, request.path).not.toContain(value);
        expect(JSON.stringify(answer.headers), request.path).not.toContain(value);
      }
      expect(JSON.stringify(main.lines)).not.toContain(value);
    });

    it('refuses format, action and signature in the body of every operation that changes something', async () => {
      const writes = operations.filter((operation) => operation.method !== 'GET');
      expect(writes.length).toBeGreaterThan(10);
      for (const operation of writes) {
        for (const name of ['format', 'action', 'signature']) {
          const answer = await main.send(operation.sender, {
            method: operation.method,
            path: concretePath(operation.path),
            payload: { [name]: 'x' },
          });
          const problem = expectContract(answer, 400);
          expect(problem.type, `${operation.key} body.${name}`).toBe(
            'urn:shortforge:problem:validation',
          );
        }
      }
    });
  });

  describe('routes that YOURLS has', () => {
    it('has no /api/v1/version and no /api/v1/yourls-api.php', async () => {
      for (const path of ['/version', '/yourls-api.php', '/yourls-api.php?action=version']) {
        for (const sender of ['key', 'none'] as const) {
          const answer = await main.send(sender, { method: 'GET', path });
          const problem = expectContract(answer, 404);
          expect(problem.type, path).toBe('urn:shortforge:problem:not-found');
        }
      }
    });

    it('answers /yourls-api.php with the 404 page', async () => {
      for (const url of ['/yourls-api.php', '/yourls-api.php?action=shorturl&format=json']) {
        const answer = await main.app.inject({ method: 'GET', url, remoteAddress: SWEEP_ADDRESS });
        expectNotFoundPage(answer);
      }
    });

    it('answers JSON whatever the Accept header asks for: no XML, JSONP or plain text', async () => {
      for (const accept of ['application/xml', 'application/javascript', 'text/plain']) {
        const answer = await main.send('key', {
          method: 'GET',
          path: '/links',
          headers: { accept },
        });
        expect(answer.statusCode, accept).toBe(200);
        expect(String(answer.headers['content-type']), accept).toMatch(/^application\/json/);
      }
    });

    it('has no route, tag or path for plugins, actions or a version', () => {
      for (const path of Object.keys(document.paths)) {
        expect(path, path).not.toMatch(/plugin|action|version|yourls|jsonp|callback/i);
      }
    });

    it('fixes the route set at build time: a route cannot be added once the server is ready', () => {
      expect(() => main.app.get('/api/v1/late', () => ({ late: true }))).toThrow();
      expect(operations.map((operation) => operation.key).sort()).toEqual(
        Object.keys(CASES).sort(),
      );
    });
  });

  describe('addresses', () => {
    it('names no address in any schema, parameter or response of the document', () => {
      const names = [...namesIn(document)];
      expect(names.length).toBeGreaterThan(50);
      expect(
        names.filter((name) => ADDRESS_NAME.test(name) && !NOT_AN_ADDRESS.includes(name)),
      ).toEqual([]);
    });

    it('returns neither the connection address nor the forwarded address in any answer or log line', async () => {
      for (const sweepCase of Object.values(CASES)) {
        await runCase({ main, setup }, sweepCase);
      }
      expect(main.answers.length).toBeGreaterThan(100);
      expect(setup.answers.length).toBeGreaterThanOrEqual(4);
      // `GET /healthz` is not scanned: it is outside the API and shows the client address on
      // purpose, as the operator's check of the proxy settings (it does not go through `send`).
      for (const world of [main, setup]) {
        for (const answer of world.answers) {
          const seen = JSON.stringify({ body: answer.body, headers: answer.headers });
          expect(seen).not.toContain(SWEEP_ADDRESS);
          expect(seen).not.toContain(SWEEP_FORWARDED);
        }
        const log = JSON.stringify(world.lines);
        expect(log).not.toContain(SWEEP_ADDRESS);
        expect(log).not.toContain(SWEEP_FORWARDED);
      }
    });

    it('answers every request of the sweep as JSON, a Problem, or nothing', () => {
      for (const world of [main, setup]) {
        for (const answer of world.answers) {
          const type = answer.headers['content-type'];
          if (answer.statusCode === 204) {
            expect(type).toBeUndefined();
          } else {
            expect(String(type)).toMatch(
              /^(application\/json; charset=utf-8|application\/problem\+json)/,
            );
          }
        }
      }
    });
  });

  describe('replacements', () => {
    it('POST /links answers 200 with the existing link when duplicates are off', async () => {
      const answer = await main.send('key', {
        method: 'POST',
        path: '/links',
        payload: { url: 'https://example.test/alpha' },
      });
      const link = expectContract(answer, 200, linkSchema);
      expect(link.id).toBe(main.alpha.id);
      expect(answer.body).not.toContain(SWEEP_ADDRESS);
      expect(answer.body).not.toContain(SWEEP_FORWARDED);
    });

    it('POST /links answers 429 Problem with Retry-After on the 61st creation within a minute', async () => {
      const limited = await SweepWorld.create('main');
      try {
        for (let n = 1; n <= 60; n++) {
          const answer = await limited.send('key', {
            method: 'POST',
            path: '/links',
            payload: { url: `https://example.test/many/${n}` },
          });
          expect(answer.statusCode, `creation ${n}`).toBe(201);
        }
        const answer = await limited.send('key', {
          method: 'POST',
          path: '/links',
          payload: { url: 'https://example.test/many/61' },
        });
        const problem = expectContract(answer, 429);
        expect(problem.type).toBe('urn:shortforge:problem:rate-limited');
        expect(Number(answer.headers['retry-after'])).toBeGreaterThan(0);
      } finally {
        await limited.close();
      }
    });

    it('GET /links replaces stats: sort, order, page and pageSize, with no random order', async () => {
      const ordered = await main.send('key', {
        method: 'GET',
        path: '/links?sort=clicks&order=desc&page=1&pageSize=100',
      });
      const body = expectContract(ordered, 200, linkPageSchema);
      const counts = body.items.map((item) => item.clickCount);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
      expect(body.items[0]?.keyword).toBe('alpha');
      const ascending = expectContract(
        await main.send('key', { method: 'GET', path: '/links?sort=clicks&order=asc' }),
        200,
        linkPageSchema,
      );
      expect(ascending.items.map((item) => item.clickCount)).toEqual(
        [...counts].sort((a, b) => a - b),
      );

      for (const query of ['pageSize=101', 'pageSize=0', 'page=0', 'sort=rand', 'order=rand']) {
        const answer = await main.send('key', { method: 'GET', path: `/links?${query}` });
        expectContract(answer, 400);
      }
    });

    it('GET /stats answers totalLinks and totalClicks equal to the summary of the list', async () => {
      const list = expectContract(
        await main.send('key', { method: 'GET', path: '/links' }),
        200,
        linkPageSchema,
      );
      const stats = expectContract(
        await main.send('key', { method: 'GET', path: '/stats' }),
        200,
        overallStatsSchema,
      );
      expect(stats.totalLinks).toBe(list.summary.allLinks);
      expect(stats.totalClicks).toBe(list.summary.allClicks);
      expect(stats.totalClicks).toBeGreaterThan(0);
    });

    it('GET /links/{id}/stats with an unknown id answers 404', async () => {
      const answer = await main.send('key', {
        method: 'GET',
        path: `/links/${UNKNOWN_LINK_ID}/stats`,
      });
      expectContract(answer, 404);
    });
  });
});
