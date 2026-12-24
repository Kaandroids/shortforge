import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { validate } from '@readme/openapi-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectContract } from './test/contract.js';
import { skipWithoutDatabase } from './test/database.js';
import { CASES, runCase, SweepWorld, UNKNOWN_LINK_ID, type SweepRequest } from './test/sweep.js';

// The contract sweep: the whole assembled application, every operation of the generated OpenAPI
// document with a success and an error answer checked against its schema, and the answers that
// every operation shares (401, 403, 405). A route added without its entry in `CASES` fails here.

interface Operation {
  key: string;
  method: string;
  path: string;
  security: unknown[] | undefined;
  responses: Record<string, unknown>;
  /** Every method of the same path, upper case. */
  siblings: string[];
}

interface Document {
  openapi: string;
  paths: Record<
    string,
    Record<string, { security?: unknown[]; responses: Record<string, unknown> }>
  >;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

function operationsOf(document: Document): Operation[] {
  const found: Operation[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    const methods = Object.keys(item).filter((name) => METHODS.includes(name));
    for (const method of methods) {
      const operation = item[method];
      if (operation === undefined) continue;
      found.push({
        key: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        security: operation.security,
        responses: operation.responses,
        siblings: methods.map((name) => name.toUpperCase()),
      });
    }
  }
  return found;
}

const isPublic = (operation: Operation) =>
  Array.isArray(operation.security) && operation.security.length === 0;
const isSessionOnly = (operation: Operation) =>
  JSON.stringify(operation.security) === JSON.stringify([{ cookieAuth: [] }]);

/** A request for the operation that is valid enough to pass whatever runs before authentication. */
function concrete(operation: Operation): SweepRequest {
  const id = operation.path.startsWith('/links') ? String(UNKNOWN_LINK_ID) : randomUUID();
  const path = operation.path.replace('{id}', id).replace('{keyword}', 'alpha');
  const hasBody = operation.method !== 'GET';
  return {
    method: operation.method as SweepRequest['method'],
    path,
    ...(hasBody ? { payload: {} } : {}),
  };
}

/** The documented status classes (`4XX`, `5XX`) that the answers of this suite have produced. */
const produced = new Map<string, Set<string>>();
const classOf = (status: number) => `${Math.floor(status / 100)}XX`;
function produce(key: string, status: number): void {
  const set = produced.get(key) ?? new Set<string>();
  set.add(classOf(status));
  produced.set(key, set);
}

/**
 * The documented error classes that no answer of this suite produces, with the reason. The
 * document names `4XX` and `5XX` for every operation; a 4XX is produced by each error case.
 */
const UNREACHABLE: Readonly<Record<string, string>> = {
  '5XX':
    'a server error needs a failing handler or a stopped database; the framework and error tests of the API and of operations produce 500 and 503 on a test route, and no real route has a path that fails on purpose',
};

describe.skipIf(skipWithoutDatabase)('the API contract sweep', () => {
  let main: SweepWorld;
  let setup: SweepWorld;
  let operations: Operation[];
  let document: Document;
  let settingsBefore: unknown[];

  const settingsRows = async (world: SweepWorld): Promise<unknown[]> =>
    (await world.db.execute(sql`SELECT key, value, updated_at FROM settings ORDER BY key`)).rows;

  beforeAll(async () => {
    main = await SweepWorld.create('main');
    setup = await SweepWorld.create('setup');
    const response = await main.send('none', { method: 'GET', path: '/openapi.json' });
    document = response.json<Document>();
    operations = operationsOf(document);
    settingsBefore = await settingsRows(main);
  });
  afterAll(async () => {
    await main.close();
    await setup.close();
  });

  it('has one case for every operation of the OpenAPI document and no other', () => {
    expect(Object.keys(CASES).sort()).toEqual(operations.map((operation) => operation.key).sort());
  });

  it('names for each case the credential that the document names for the operation', () => {
    for (const operation of operations) {
      const expected = isPublic(operation) ? 'none' : isSessionOnly(operation) ? 'session' : 'key';
      const actual = CASES[operation.key]?.as;
      // 'key' stands for an operation that a key and a session may both call.
      expect(actual, operation.key).toBe(expected);
    }
  });

  describe('every operation, one success and one error', () => {
    for (const [key, sweepCase] of Object.entries(CASES)) {
      it(`${key} answers ${sweepCase.success.status} and ${sweepCase.error.status} as documented`, async () => {
        const operation = operations.find((candidate) => candidate.key === key);
        expect(operation, key).toBeDefined();
        const { success, error } = await runCase({ main, setup }, sweepCase);
        expectContract(success, sweepCase.success.status, sweepCase.success.schema);
        expectContract(error, sweepCase.error.status);
        for (const answer of [success, error]) {
          const documented =
            operation?.responses[String(answer.statusCode)] !== undefined ||
            operation?.responses[classOf(answer.statusCode)] !== undefined;
          expect(documented, `${key} ${answer.statusCode} is documented`).toBe(true);
        }
        produce(key, success.statusCode);
        produce(key, error.statusCode);
      });
    }
  });

  describe('the answers that every operation shares', () => {
    it('answers 401 with WWW-Authenticate: Bearer to every operation that is not public', async () => {
      const closed = operations.filter((operation) => !isPublic(operation));
      expect(closed.length).toBeGreaterThan(15);
      for (const operation of closed) {
        const answer = await main.send('none', concrete(operation));
        const problem = expectContract(answer, 401);
        expect(problem.type, operation.key).toBe('urn:shortforge:problem:unauthenticated');
        expect(answer.headers['www-authenticate'], operation.key).toBe('Bearer');
        produce(operation.key, 401);
      }
    });

    it('answers 403 to a session-only operation called with an API key', async () => {
      const sessionOnly = operations.filter(isSessionOnly);
      expect(sessionOnly.length).toBeGreaterThan(8);
      for (const operation of sessionOnly) {
        const answer = await main.send('key', concrete(operation));
        const problem = expectContract(answer, 403);
        expect(problem.type, operation.key).toBe('urn:shortforge:problem:forbidden');
        produce(operation.key, 403);
      }
    });

    it('answers 405 with Allow to a method that the path does not have', async () => {
      for (const operation of operations) {
        // PUT is a method that no route of the API has.
        const request = concrete(operation);
        const answer = await main.send(
          'key',
          { method: 'GET', path: request.path },
          {
            method: 'PUT',
          },
        );
        const problem = expectContract(answer, 405);
        expect(problem.type, operation.key).toBe('urn:shortforge:problem:method-not-allowed');
        const allowed = String(answer.headers['allow']).split(/,\s*/);
        for (const method of operation.siblings) expect(allowed, operation.key).toContain(method);
        expect(allowed, operation.key).not.toContain('PUT');
        produce(operation.key, 405);
      }
    });

    it('produces every documented error status, or lists it as unreachable with its reason', () => {
      const documented = new Set<string>();
      for (const operation of operations) {
        for (const status of Object.keys(operation.responses)) {
          if (/^[45]/.test(status)) documented.add(status);
        }
      }
      expect([...documented].sort()).toEqual(['4XX', '5XX']);
      for (const operation of operations) {
        const made = produced.get(operation.key) ?? new Set<string>();
        for (const status of Object.keys(operation.responses).filter((name) =>
          /^[45]/.test(name),
        )) {
          const reason = UNREACHABLE[status];
          if (reason === undefined) {
            expect(made.has(status), `${operation.key} ${status} is produced`).toBe(true);
          } else {
            expect(reason.length, `${status} has a reason`).toBeGreaterThan(20);
            expect(made.has(status), `${operation.key} ${status} is listed but produced`).toBe(
              false,
            );
          }
        }
      }
    });
  });

  describe('outside the operations table', () => {
    it('serves the OpenAPI document without credentials, as 3.1 JSON that validates', async () => {
      const answer = await main.send('none', { method: 'GET', path: '/openapi.json' });
      expect(answer.statusCode).toBe(200);
      expect(answer.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(document.openapi).toBe('3.1.0');
      expect((await validate(structuredClone(document) as never)).valid).toBe(true);
    });

    it('answers GET /healthz with its shape', async () => {
      const answer = await main.app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '203.0.113.9',
      });
      expect(answer.statusCode).toBe(200);
      expect(Object.keys(answer.json<object>()).sort()).toEqual([
        'clientAddress',
        'database',
        'status',
        'version',
        'viaTrustedProxy',
      ]);
      expect(answer.json<{ status: string; database: string }>()).toMatchObject({
        status: 'ok',
        database: 'ok',
      });
    });

    it('answers a CORS preflight on an operation with 204 for a listed origin only', async () => {
      const listed = 'https://app.example';
      const cors = await SweepWorld.create('setup', { CORS_ORIGINS: listed });
      try {
        const preflight = (origin: string) =>
          cors.app.inject({
            method: 'OPTIONS',
            url: '/api/v1/links',
            headers: {
              origin,
              'access-control-request-method': 'POST',
              'access-control-request-headers': 'authorization',
            },
          });
        const allowed = await preflight(listed);
        expect(allowed.statusCode).toBe(204);
        expect(allowed.headers['access-control-allow-origin']).toBe(listed);
        expect(allowed.headers['access-control-allow-credentials']).toBeUndefined();
        const refused = await preflight('https://evil.example');
        expect(refused.headers['access-control-allow-origin']).toBeUndefined();
        const without = await main.app.inject({
          method: 'OPTIONS',
          url: '/api/v1/links',
          headers: {
            origin: listed,
            'access-control-request-method': 'POST',
          },
        });
        expect(without.headers['access-control-allow-origin']).toBeUndefined();
      } finally {
        await cors.close();
      }
    });
  });

  describe('replacements named in the contract', () => {
    it('GET /links/expand answers 404 Problem for an unknown keyword and names the field for another host', async () => {
      const unknown = await main.send('key', { method: 'GET', path: '/links/expand?keyword=nope' });
      expectContract(unknown, 404);
      const other = await main.send('key', {
        method: 'GET',
        path: '/links/expand?shortUrl=https%3A%2F%2Fother.example%2Falpha',
      });
      const problem = expectContract(other, 400);
      expect(problem.errors?.map((error) => error.field)).toEqual(['query.shortUrl']);
    });

    it('GET /links answers 400 for an unknown sort and an unknown order, and has no random order', async () => {
      for (const query of ['sort=rand', 'sort=random', 'order=sideways', 'order=rand']) {
        const answer = await main.send('key', { method: 'GET', path: `/links?${query}` });
        const problem = expectContract(answer, 400);
        expect(problem.errors?.[0]?.field, query).toBe(`query.${query.split('=')[0]}`);
      }
      const schema = JSON.stringify(document.paths['/links']);
      expect(schema).not.toMatch(/rand/i);
    });
  });

  // Keep this test last: it compares the rows with their state before every test above ran.
  it('changes no setting except the site name that PATCH /site sets, and the 400 case leaves it', async () => {
    // The main world starts with no settings, so "unchanged" is measured from an empty table.
    expect(settingsBefore).toEqual([]);
    const rows = (await settingsRows(main)) as { key: string; value: unknown }[];
    const other = (list: { key: string }[]) => list.filter((row) => row.key !== 'site_name');
    expect(other(rows)).toEqual(other(settingsBefore as { key: string }[]));
    expect(rows.find((row) => row.key === 'site_name')?.value).toBe('Sweep');
  });
});
