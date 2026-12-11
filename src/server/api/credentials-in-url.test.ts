import { afterEach, describe, expect, it, vi } from 'vitest';
import { pagedResponseSchema } from '../../shared/pagination.js';
import { problem, problemSchema } from '../../shared/problem.js';
import { z } from 'zod';
import { buildTestApp, type TestApp } from '../test/app.js';
import { stubAuthenticate } from '../test/auth.js';
import { fixtureFeature, fixturePublicFeature } from '../test/fixture-routes.js';
import { REFUSED_QUERY_NAMES } from './credentials-in-url.js';
import type { Authenticate } from './index.js';

const FULL_KEY = `sf_${'A1b2C3d4'.repeat(5)}xyz`;
const auth = { authorization: 'Bearer test-key' };
const DETAIL = 'API keys and credentials are accepted only in the Authorization header';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

async function start(authenticate: Authenticate = stubAuthenticate): Promise<TestApp> {
  current = await buildTestApp({
    authenticate,
    features: [fixtureFeature(), fixturePublicFeature()],
  });
  return current;
}

interface ProblemBody {
  type: string;
  detail: string;
  errors: { field: string; message: string }[];
}

describe('credential refusal', () => {
  it('has the key fixture in the key format', () => {
    expect(FULL_KEY).toMatch(/^sf_[A-Za-z0-9_-]{43}$/);
  });

  it.each(REFUSED_QUERY_NAMES.flatMap((name) => [name, name.toUpperCase()]))(
    'refuses the name %s before authentication',
    async (name) => {
      const authenticate = vi.fn(stubAuthenticate);
      const { app, lines } = await start(authenticate);
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/things?${name}=secret-probe-value`,
        headers: auth,
      });
      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
      const body = response.json<ProblemBody>();
      expect(problemSchema.parse(body)).toBeTruthy();
      expect(body.type).toBe('urn:shortforge:problem:validation');
      expect(body.detail).toBe(DETAIL);
      expect(body.errors).toEqual([
        { field: `query.${name.toLowerCase()}`, message: 'Not accepted in the URL' },
      ]);
      expect(response.body).not.toContain('secret-probe-value');
      expect(JSON.stringify(lines)).not.toContain('secret-probe-value');
      expect(authenticate).not.toHaveBeenCalled();
    },
  );

  it('refuses a full key value in any parameter, also an unknown one and a public route', async () => {
    const authenticate = vi.fn(stubAuthenticate);
    const { app, lines } = await start(authenticate);
    for (const url of [
      `/api/v1/things?q=${FULL_KEY}`,
      `/api/v1/things?whatever=${FULL_KEY}`,
      `/api/v1/site?x=${FULL_KEY}`,
      `/api/v1/nowhere?x=${FULL_KEY}`,
      `/api/v1/things?q=${encodeURIComponent(FULL_KEY)}&a=1`,
    ]) {
      const response = await app.inject({ method: 'GET', url, headers: auth });
      expect(response.statusCode, url).toBe(400);
      const body = response.json<ProblemBody>();
      expect(body.errors[0]?.message).toBe('Not accepted in the URL');
      expect(body.errors[0]?.field).toMatch(/^query\./);
      expect(response.body).not.toContain(FULL_KEY);
    }
    expect(JSON.stringify(lines)).not.toContain(FULL_KEY);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('refuses before the 401, so a missing credential does not matter', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/things?token=x' });
    expect(response.statusCode).toBe(400);
  });

  it('passes a keyword that only starts with sf_ and names that only contain a refused name', async () => {
    const { app } = await start();
    const promo = await app.inject({
      method: 'GET',
      url: '/api/v1/paged?keyword=sf_promo',
      headers: auth,
    });
    expect(promo.statusCode).toBe(200);
    const longer = await app.inject({
      method: 'GET',
      url: `/api/v1/paged?keyword=${FULL_KEY}y`,
      headers: auth,
    });
    expect(longer.statusCode).toBe(200);
    const near = await app.inject({
      method: 'GET',
      url: `/api/v1/things?q=${FULL_KEY.slice(0, -1)}`,
      headers: auth,
    });
    expect(near.statusCode).toBe(200);
    const keyword = await app.inject({
      method: 'GET',
      url: '/api/v1/things?q=keyword',
      headers: auth,
    });
    expect(keyword.statusCode).toBe(200);
  });

  it('never puts a key in the OpenAPI document', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(response.body).not.toMatch(/sf_[A-Za-z0-9_-]{43}/);
  });
});

describe('paged list', () => {
  it('answers a page with its numbers', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/paged?page=2&pageSize=20',
      headers: auth,
    });
    const body = response.json<{ items: unknown[]; totalPages: number }>();
    expect(response.statusCode).toBe(200);
    expect(body.items).toHaveLength(20);
    expect(body).toMatchObject({ page: 2, pageSize: 20, totalItems: 53, totalPages: 3 });
  });

  it('uses the defaults 1 and 25', async () => {
    const { app } = await start();
    const body = (await app.inject({ method: 'GET', url: '/api/v1/paged', headers: auth })).json<{
      items: unknown[];
      page: number;
      pageSize: number;
    }>();
    expect(body).toMatchObject({ page: 1, pageSize: 25 });
    expect(body.items).toHaveLength(25);
  });

  it('answers 200 with empty items beyond the last page and for no match', async () => {
    const { app } = await start();
    const beyond = await app.inject({ method: 'GET', url: '/api/v1/paged?page=9', headers: auth });
    expect(beyond.statusCode).toBe(200);
    expect(beyond.json()).toMatchObject({ items: [], page: 9, totalItems: 53, totalPages: 3 });
    const none = await app.inject({
      method: 'GET',
      url: '/api/v1/paged?keyword=nothing',
      headers: auth,
    });
    expect(none.json()).toMatchObject({ items: [], totalItems: 0, totalPages: 0 });
  });

  it.each(['page=0', 'pageSize=0', 'pageSize=101', 'page=1.5', 'page=1e2', 'page=', 'sort=random'])(
    'refuses %s with 400 validation',
    async (query) => {
      const { app } = await start();
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/paged?${query}`,
        headers: auth,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ProblemBody>().type).toBe('urn:shortforge:problem:validation');
    },
  );

  it('matches pagedResponseSchema (contract)', async () => {
    const { app } = await start();
    const schema = pagedResponseSchema(z.object({ id: z.string(), name: z.string() })).strict();
    for (const url of [
      '/api/v1/paged',
      '/api/v1/paged?page=3&pageSize=20',
      '/api/v1/paged?page=9',
    ]) {
      const response = await app.inject({ method: 'GET', url, headers: auth });
      expect(schema.safeParse(response.json()).success, url).toBe(true);
    }
  });

  it('shows the paged schemas in the OpenAPI document', async () => {
    const { app } = await start();
    const doc = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json<{
      paths: Record<string, Record<string, Record<string, unknown>>>;
    }>();
    const operation = doc.paths['/paged']?.['get'] as {
      parameters: { name: string; in: string; schema: Record<string, unknown> }[];
      responses: Record<string, { content: Record<string, { schema: { properties: object } }> }>;
    };
    const names = operation.parameters.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['page', 'pageSize', 'keyword']));
    const page = operation.parameters.find((p) => p.name === 'page');
    expect(page?.in).toBe('query');
    expect(JSON.stringify(page)).toContain('Default 1');
    expect(JSON.stringify(operation.parameters.find((p) => p.name === 'pageSize'))).toContain(
      '1 to 100',
    );
    const response = operation.responses['200']?.content['application/json']?.schema;
    expect(Object.keys(response?.properties ?? {})).toEqual([
      'items',
      'page',
      'pageSize',
      'totalItems',
      'totalPages',
    ]);
  });
});

describe('request log', () => {
  async function logOf(
    url: string,
    headers: Record<string, string> = auth,
    authenticate: Authenticate = stubAuthenticate,
  ) {
    const { app, lines } = await start(authenticate);
    const response = await app.inject({ method: 'GET', url, headers });
    const line = lines.find((l) => l['msg'] === 'request');
    return { response, line, lines };
  }

  it('logs 200 at info', async () => {
    const { line } = await logOf('/api/v1/paged?keyword=probe-q&page=2');
    expect(line?.['level']).toBe(30);
    expect(line).toMatchObject({ method: 'GET', route: '/api/v1/paged', status: 200 });
  });

  it('logs no query string', async () => {
    const { lines } = await logOf(`/api/v1/paged?keyword=probe-q&token=${FULL_KEY}`);
    const text = JSON.stringify(lines);
    expect(text).not.toContain('probe-q');
    expect(text).not.toContain('keyword=');
    expect(text).not.toContain(FULL_KEY);
    expect(text).not.toContain('Bearer');
  });

  it('logs 401 at warn', async () => {
    const { line, response } = await logOf('/api/v1/things', {});
    expect(response.statusCode).toBe(401);
    expect(line?.['level']).toBe(40);
  });

  it('logs 403 at warn', async () => {
    const { line, response } = await logOf('/api/v1/things', auth, () =>
      Promise.reject(problem.forbidden('No')),
    );
    expect(response.statusCode).toBe(403);
    expect(line?.['level']).toBe(40);
  });

  it('logs 429 at warn', async () => {
    const { app, lines } = await start();
    for (let i = 0; i < 4; i += 1) {
      await app.inject({ method: 'GET', url: '/api/v1/limited', headers: auth });
    }
    const last = lines.filter((l) => l['msg'] === 'request').at(-1);
    expect(last).toMatchObject({ status: 429, level: 40 });
  });

  it('logs 500 at error with class and stack', async () => {
    const { response, line, lines } = await logOf('/api/v1/boom');
    expect(response.statusCode).toBe(500);
    expect(line?.['level']).toBe(50);
    const failure = lines.find((l) => l['err'] !== undefined);
    const err = failure?.['err'] as { type?: string; stack?: string };
    expect(failure?.['level']).toBe(50);
    expect(err.type).toBe('Error');
    expect(err.stack).toContain('    at ');
  });
});
