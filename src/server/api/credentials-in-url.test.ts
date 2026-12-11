import net from 'node:net';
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

  it.each([
    `?${FULL_KEY}`,
    `?${FULL_KEY}=`,
    `?${FULL_KEY}=1`,
    `?a=1&${FULL_KEY}=1`,
    `?x${FULL_KEY}=1`,
    `?${FULL_KEY}%20=1`,
    `?${FULL_KEY}%00=1`,
    `?${FULL_KEY}.=1`,
    `?Bearer%20${FULL_KEY}`,
    `?x${FULL_KEY}=${FULL_KEY}`,
  ])('refuses a key used as a parameter name (%#) without naming it', async (query) => {
    const authenticate = vi.fn(stubAuthenticate);
    const { app, lines } = await start(authenticate);
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/paged${query}`,
      headers: auth,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ProblemBody>().errors).toEqual([
      { field: 'query', message: 'Not accepted in the URL' },
    ]);
    expect(response.body).not.toContain(FULL_KEY);
    expect(JSON.stringify(lines)).not.toContain(FULL_KEY);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it.each([
    `/api/v1/things?a=1&q=${FULL_KEY}#x`,
    `/api/v1/things?q=${FULL_KEY}&q=2`,
    `/api/v1/things?q=1&q=${FULL_KEY}`,
  ])('refuses a key in a repeated or later parameter (%s)', async (url) => {
    const authenticate = vi.fn(stubAuthenticate);
    const { app } = await start(authenticate);
    const response = await app.inject({ method: 'GET', url, headers: auth });
    expect(response.statusCode, url).toBe(400);
    expect(response.json<ProblemBody>().errors[0]?.message).toBe('Not accepted in the URL');
    expect(response.body).not.toContain(FULL_KEY);
    expect(authenticate).not.toHaveBeenCalled();
  });

  // `app.inject` drops the fragment, so these go over a real socket with the raw request target.
  it.each([
    [`/api/v1/paged#keyword=${FULL_KEY}`, 'query.keyword'],
    [`/api/v1/things?a=1#&key=${FULL_KEY}`, 'query.key'],
    [`/api/v1/things?a=1#&q=${FULL_KEY}`, 'query.q'],
    ['/api/v1/paged#token=secret-probe-value', 'query.token'],
  ])('refuses what Fastify parses as the query, also after a # (%s)', async (target, field) => {
    const authenticate = vi.fn(stubAuthenticate);
    const { app } = await start(authenticate);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address() as net.AddressInfo;
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(address.port, '127.0.0.1', () => {
        socket.write(
          `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAuthorization: Bearer test-key\r\n\r\n`,
        );
      });
      let data = '';
      socket.on('data', (chunk: Buffer) => (data += chunk.toString()));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    expect(raw.startsWith('HTTP/1.1 400'), raw).toBe(true);
    expect(raw).toContain(`"field":"${field}"`);
    expect(raw).toContain('Not accepted in the URL');
    expect(raw).not.toContain(FULL_KEY);
    expect(raw).not.toContain('secret-probe-value');
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('does not echo an unknown query name that holds sf_ in the validation answer', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/paged?sf_partial=1',
      headers: auth,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ProblemBody>().errors).toEqual([
      { field: 'query', message: 'The request is not valid.' },
    ]);
    expect(response.body).not.toContain('sf_partial');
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
    await app.inject({ method: 'GET', url: `/api/v1/things?q=${FULL_KEY}`, headers: auth });
    const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(FULL_KEY);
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
    expect(page?.schema).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 1,
    });
    expect(page).toMatchObject({ description: 'Page number, from 1. Default 1.' });
    expect(page?.schema).not.toHaveProperty('pattern');
    const pageSize = operation.parameters.find((p) => p.name === 'pageSize');
    expect(pageSize?.schema).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 25,
    });
    expect(pageSize).toMatchObject({ description: 'Items per page, 1 to 100. Default 25.' });
    expect(pageSize?.schema).not.toHaveProperty('pattern');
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

  it('logs no query string, address, agent, cookie or header', async () => {
    const { app, lines } = await start();
    await app.inject({
      method: 'GET',
      url: `/api/v1/paged?keyword=probe-q&token=${FULL_KEY}`,
      remoteAddress: '198.51.100.9',
      headers: {
        authorization: 'Bearer probe-bearer',
        'user-agent': 'probe-agent/1.0',
        cookie: 'sid=probe-cookie',
        'x-forwarded-for': '192.0.2.44',
      },
    });
    await app.inject({
      method: 'GET',
      url: '/api/v1/paged?keyword=probe-q',
      remoteAddress: '198.51.100.9',
      headers: { authorization: 'Bearer probe-bearer', 'user-agent': 'probe-agent/1.0' },
    });
    const requests = lines.filter((l) => l['msg'] === 'request');
    expect(requests).toHaveLength(2);
    for (const line of requests) {
      expect(Object.keys(line).sort()).toEqual(
        ['durationMs', 'level', 'method', 'msg', 'requestId', 'route', 'status', 'time'].sort(),
      );
    }
    const text = JSON.stringify(lines);
    for (const probe of [
      'probe-q',
      'keyword=',
      FULL_KEY,
      'Bearer',
      'probe-bearer',
      '198.51.100.9',
      '192.0.2.44',
      'probe-agent',
      'probe-cookie',
    ]) {
      expect(text).not.toContain(probe);
    }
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
