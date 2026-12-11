import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { problem, problemSchema } from '../../shared/problem.js';
import { buildTestApp, type TestApp } from '../test/app.js';
import { stubAuthenticate } from '../test/auth.js';
import { fixtureFeature, fixturePublicFeature } from '../test/fixture-routes.js';
import { denyAll, type ApiFeature, type Authenticate } from './index.js';

const key = { authorization: 'Bearer test-key' };
let current: TestApp | undefined;

async function start(overrides: Parameters<typeof buildTestApp>[0] = {}): Promise<TestApp> {
  current = await buildTestApp({
    features: [fixtureFeature(), fixturePublicFeature()],
    ...overrides,
  });
  return current;
}

afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

interface ProblemBody {
  type: string;
  status: number;
  requestId: string;
  errors?: { field: string; message: string }[];
  detail: string;
}

describe('authentication', () => {
  it('answers 401 with WWW-Authenticate and the request id when no credential is found', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(response.headers['www-authenticate']).toBe('Bearer');
    const body = response.json<ProblemBody>();
    expect(problemSchema.parse(body)).toBeTruthy();
    expect(body.type).toBe('urn:shortforge:problem:unauthenticated');
    expect(body.requestId).toBe(response.headers['x-request-id']);
  });

  it.each(['?callback=fn', '?format=jsonp&jsonp=fn'])(
    'answers a YOURLS-style call %s without a credential with 401 before validating',
    async (query) => {
      const { app } = await start();
      const response = await app.inject({ method: 'GET', url: `/api/v1/things${query}` });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.json<ProblemBody>().type).toBe('urn:shortforge:problem:unauthenticated');
    },
  );

  it('answers 401 for an unknown key', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/whoami',
      headers: { authorization: 'Bearer nope' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('gives the handler request.auth for a key and for a session cookie', async () => {
    const { app } = await start();
    const withKey = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key });
    expect(withKey.json()).toEqual({ username: 'test', via: 'key' });
    const second = await app.inject({
      method: 'GET',
      url: '/api/v1/whoami',
      headers: { authorization: 'Bearer test-key-2' },
    });
    expect(second.json()).toEqual({ username: 'test2', via: 'key' });
    const session = await app.inject({
      method: 'GET',
      url: '/api/v1/whoami',
      headers: { cookie: 'a=b; sf_session=test-session' },
    });
    expect(session.json()).toEqual({ username: 'test', via: 'session' });
  });

  it('answers 401 on every authenticated route under denyAll', async () => {
    const { app } = await start({ authenticate: denyAll });
    for (const [method, url] of [
      ['GET', '/api/v1/things'],
      ['GET', '/api/v1/things/1'],
      ['DELETE', '/api/v1/things/1'],
      ['GET', '/api/v1/whoami'],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
    }
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      payload: { name: 'a' },
    });
    expect(post.statusCode).toBe(401);
  });

  it('lets a Problem thrown by the authenticator answer with its own title', async () => {
    const authenticate: Authenticate = () => Promise.reject(problem.unauthenticated('Key revoked'));
    const { app } = await start({ authenticate });
    const response = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    expect(response.statusCode).toBe(401);
    expect(response.json<{ title: string }>().title).toBe('Key revoked');
  });

  it('gives the authenticator the parsed cookies and the reply, so it can set a cookie', async () => {
    const seen: (string | undefined)[] = [];
    const authenticate: Authenticate = (request, reply) => {
      seen.push(request.cookies['sf_session']);
      void reply.header('Set-Cookie', 'sf_session=next; Path=/');
      return Promise.resolve({ user: { id: 'u1', username: 'test' }, via: 'session' });
    };
    const { app } = await start({ authenticate });
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/whoami',
      headers: { cookie: 'sf_session=abc; other=1' },
    });
    expect(response.statusCode).toBe(200);
    expect(seen).toEqual(['abc']);
    expect(response.headers['set-cookie']).toBe('sf_session=next; Path=/');
  });

  it('answers a failing authenticator with the generic 500', async () => {
    const authenticate: Authenticate = () => Promise.reject(new Error('auth-secret-probe'));
    const { app } = await start({ authenticate });
    const response = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('auth-secret-probe');
  });

  it('answers a public route without credentials and leaves request.auth null', async () => {
    const authenticate = vi.fn<Authenticate>(stubAuthenticate);
    const { app } = await start({ authenticate });
    const response = await app.inject({ method: 'GET', url: '/api/v1/public/stats/abc' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ keyword: 'abc' });
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('answers HEAD on an authenticated GET route with 401 without calling the handler', async () => {
    const calls = vi.fn();
    const authenticate = vi.fn<Authenticate>(denyAll);
    const { app } = await start({
      authenticate,
      features: [
        {
          name: 'head',
          routes: (scope) => {
            scope.get(
              '/probe',
              {
                schema: {
                  summary: 'Probe',
                  response: {
                    200: z.object({ ok: z.boolean() }),
                  },
                },
              },
              () => {
                calls();
                return { ok: true };
              },
            );
            return Promise.resolve();
          },
        },
      ],
    });
    const response = await app.inject({ method: 'HEAD', url: '/api/v1/probe' });
    expect(response.statusCode).toBe(401);
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(calls).not.toHaveBeenCalled();
  });

  it('answers HEAD on a public GET route', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'HEAD', url: '/api/v1/site' });
    expect(response.statusCode).toBe(200);
  });
});

describe('authenticator results', () => {
  it('answers 401 when the authenticator returns undefined', async () => {
    const authenticate = (() => Promise.resolve(undefined)) as unknown as Authenticate;
    const { app } = await start({ authenticate });
    const response = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    expect(response.statusCode).toBe(401);
  });
});

describe('route metadata', () => {
  it('tags every route with its feature and leaves public routes without security', async () => {
    // The schema object of a route is changed in place by the route rules; collect the objects.
    const seen: { url: string; schema: Record<string, unknown> }[] = [];
    const methods = ['get', 'post', 'put', 'patch', 'delete'];
    const wrap = (feature: ApiFeature): ApiFeature => ({
      name: feature.name,
      routes: async (scope) => {
        const watching = new Proxy(scope, {
          get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof property !== 'string' || !methods.includes(property)) return value;
            return (
              url: string,
              options: { schema?: Record<string, unknown> },
              ...rest: unknown[]
            ) => {
              if (options.schema !== undefined) seen.push({ url, schema: options.schema });
              return (value as (...args: unknown[]) => unknown).call(target, url, options, ...rest);
            };
          },
        });
        await feature.routes(watching, {});
      },
    });
    await start({ features: [wrap(fixtureFeature()), wrap(fixturePublicFeature())] });
    const schemaOf = (url: string) => seen.find((route) => route.url.endsWith(url))?.schema ?? {};
    expect(schemaOf('/things')['tags']).toEqual(['fixtures']);
    expect(schemaOf('/site')['tags']).toEqual(['public-fixtures']);
    expect(schemaOf('/site')['security']).toEqual([]);
    expect(schemaOf('/things')['security']).toBeUndefined();
  });
});

describe('404 and 405', () => {
  it('answers an unknown path with 404 and the method of a known path with 405, before authentication', async () => {
    const authenticate = vi.fn<Authenticate>(stubAuthenticate);
    const { app } = await start({ authenticate });
    const missing = await app.inject({ method: 'GET', url: '/api/v1/nothing-here?x=1' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json<ProblemBody>().type).toBe('urn:shortforge:problem:not-found');
    expect(missing.headers['content-type']).toContain('application/problem+json');
    const root = await app.inject({ method: 'GET', url: '/api/v1' });
    expect(root.statusCode).toBe(404);
    const wrong = await app.inject({ method: 'PUT', url: '/api/v1/things?x=1' });
    expect(wrong.statusCode).toBe(405);
    expect(wrong.json<ProblemBody>().type).toBe('urn:shortforge:problem:method-not-allowed');
    expect(wrong.headers['allow']).toBe('GET, HEAD, POST');
    const wrongParameter = await app.inject({ method: 'PATCH', url: '/api/v1/things/7' });
    expect(wrongParameter.statusCode).toBe(405);
    expect(wrongParameter.headers['allow']).toBe('DELETE, GET, HEAD');
    const tooDeep = await app.inject({ method: 'GET', url: '/api/v1/things/7/x' });
    expect(tooDeep.statusCode).toBe(404);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('keeps a plain 404 page outside /api/v1', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api-other' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('text/html');
  });
});

describe('input rules', () => {
  it('answers 415 for a body that is not JSON or is a form', async () => {
    const { app } = await start();
    const text = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: { ...key, 'content-type': 'text/plain' },
      payload: 'name=a',
    });
    expect(text.statusCode).toBe(415);
    expect(text.json<ProblemBody>().type).toBe('urn:shortforge:problem:unsupported-media-type');
    const form = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: { ...key, 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'name=a',
    });
    expect(form.statusCode).toBe(415);
  });

  it('answers a body without a content type with 415', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: key,
      payload: Buffer.from('{"name":"a"}'),
    });
    expect(response.statusCode).toBe(415);
  });

  it('answers 413 above 64 KB and accepts a body just below it', async () => {
    const { app } = await start();
    const send = (name: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/things',
        headers: { ...key, 'content-type': 'application/json' },
        payload: JSON.stringify({ name }),
      });
    const large = await send('x'.repeat(65536));
    expect(large.statusCode).toBe(413);
    expect(large.json<ProblemBody>().type).toBe('urn:shortforge:problem:payload-too-large');
    expect((await send('x'.repeat(65000))).statusCode).toBe(201);
  });

  it('answers 400 for malformed and for empty JSON', async () => {
    const { app } = await start();
    for (const payload of ['{"name":', '']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/things',
        headers: { ...key, 'content-type': 'application/json' },
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ProblemBody>().errors).toEqual([
        { field: 'body', message: 'The body is not valid JSON' },
      ]);
    }
  });

  it('refuses an unknown body field and lists the fields that failed', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: key,
      payload: { name: '', extra: 'secret-value-probe' },
    });
    expect(response.statusCode).toBe(400);
    const body = response.json<ProblemBody>();
    expect(body.type).toBe('urn:shortforge:problem:validation');
    expect(body.errors?.map((error) => error.field).sort()).toEqual(['body.extra', 'body.name']);
    expect(response.body).not.toContain('secret-value-probe');
  });

  it('refuses an unknown query parameter and a repeated one', async () => {
    const { app } = await start();
    const unknown = await app.inject({
      method: 'GET',
      url: '/api/v1/things?format=xml',
      headers: key,
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json<ProblemBody>().errors?.[0]?.field).toBe('query.format');
    const repeated = await app.inject({
      method: 'GET',
      url: '/api/v1/things?q=1&q=2',
      headers: key,
    });
    expect(repeated.statusCode).toBe(400);
    expect(repeated.json<ProblemBody>().errors?.[0]?.field).toBe('query.q');
  });

  it('names a failing path parameter', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/numbered/abc',
      headers: key,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ProblemBody>().errors?.[0]?.field).toBe('params.id');
  });

  it('lists at most 20 failed fields', async () => {
    const { app } = await start();
    const payload = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`extra${i}`, 1]));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: key,
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<ProblemBody>().errors).toHaveLength(20);
  });

  it('refuses a body on a DELETE route without a body schema and accepts the call without one', async () => {
    const { app } = await start();
    const refused = await app.inject({
      method: 'DELETE',
      url: '/api/v1/things/1',
      headers: key,
      payload: { a: 1 },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<ProblemBody>().errors).toEqual([
      { field: 'body', message: 'A body is not accepted here' },
    ]);
    const allowed = await app.inject({ method: 'DELETE', url: '/api/v1/things/1', headers: key });
    expect(allowed.statusCode).toBe(200);
  });

  it('checks authentication before refusing the body of a body-less route', async () => {
    const { app } = await start();
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/v1/things/1',
      payload: { a: 1 },
    });
    expect(response.statusCode).toBe(401);
  });

  it('refuses a body on GET and HEAD before parsing and before authentication', async () => {
    const authenticate = vi.fn<Authenticate>(stubAuthenticate);
    const { app } = await start({ authenticate });
    for (const method of ['GET', 'HEAD'] as const) {
      const withLength = await app.inject({
        method,
        url: '/api/v1/things',
        headers: { ...key, 'content-type': 'application/json' },
        payload: '{}',
      });
      expect(withLength.statusCode, method).toBe(400);
      const chunked = await app.inject({
        method,
        url: '/api/v1/things',
        headers: { ...key, 'transfer-encoding': 'chunked' },
      });
      expect(chunked.statusCode, method).toBe(400);
    }
    const unknownPath = await app.inject({ method: 'GET', url: '/api/v1/unknown', payload: 'x' });
    expect(unknownPath.statusCode).toBe(400);
    const body = unknownPath.json<ProblemBody>();
    expect(body.errors).toEqual([{ field: 'body', message: 'A body is not accepted here' }]);
    expect(authenticate).not.toHaveBeenCalled();
  });
});

describe('answers', () => {
  it('answers a Problem thrown in a feature route with its status and title', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/conflict', headers: key });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ title: string }>().title).toBe(problem.conflict().title);
  });

  it('sends success as application/json and drops a field the response schema does not name', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/leak', headers: key });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(z.object({ visible: z.string() }).strict().parse(response.json())).toEqual({
      visible: 'yes',
    });
    expect(response.json()).toEqual({ visible: 'yes' });
    const list = await app.inject({ method: 'GET', url: '/api/v1/things', headers: key });
    expect(list.json()).toEqual({ items: [{ id: '1', name: 'first' }] });
  });

  it('keeps the status of a typed Problem and sends each header once', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/things/9', headers: key });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    const unauthenticated = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    expect(unauthenticated.headers['www-authenticate']).toBe('Bearer');
    const wrong = await app.inject({ method: 'PUT', url: '/api/v1/things' });
    expect(wrong.headers['allow']).toBe('GET, HEAD, POST');
    expect(wrong.headers['content-type']).toBe('application/problem+json; charset=utf-8');
  });

  it('answers a throwing handler with the generic 500 and logs it once with the request id', async () => {
    const { app, lines } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/boom', headers: key });
    expect(response.statusCode).toBe(500);
    const body = response.json<ProblemBody>();
    expect(body.type).toBe('urn:shortforge:problem:server-error');
    expect(body.requestId).toBe(response.headers['x-request-id']);
    expect(response.body).not.toContain('boom-message-probe');
    expect(response.body).not.toContain('register.test');
    const failures = lines.filter((line) => line['msg'] === 'request failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]?.['requestId']).toBe(body.requestId);
    expect(JSON.stringify(failures[0])).toContain('boom-message-probe');
  });

  it('answers a response that fails its schema with the generic 500', async () => {
    const { app, lines } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/bad-shape', headers: key });
    expect(response.statusCode).toBe(500);
    const body = response.json<ProblemBody>();
    expect(body.type).toBe('urn:shortforge:problem:server-error');
    expect(body.detail).not.toContain('42');
    expect(JSON.stringify({ ...body, requestId: undefined })).not.toContain('42');
    expect(lines.filter((line) => line['msg'] === 'request failed')).toHaveLength(1);
  });

  it('gives each error type the status class of its status', async () => {
    const { app } = await start();
    const cases: [string, string, number, Record<string, unknown>?][] = [
      ['GET', '/api/v1/whoami', 401],
      ['GET', '/api/v1/missing', 404],
      ['POST', '/api/v1/things', 415, { headers: { ...key, 'content-type': 'text/plain' } }],
      [
        'POST',
        '/api/v1/things',
        413,
        {
          headers: { ...key, 'content-type': 'application/json' },
          payload: JSON.stringify({ name: 'x'.repeat(65536) }),
        },
      ],
      ['PUT', '/api/v1/things', 405],
      ['GET', '/api/v1/things?format=xml', 400, { headers: key }],
      ['GET', '/api/v1/boom', 500, { headers: key }],
      ['GET', '/api/v1/leak', 200, { headers: key }],
    ];
    for (const [method, url, status, extra] of cases) {
      const response = await app.inject({ method: method as 'GET', url, ...extra });
      expect(response.statusCode).toBe(status);
      expect(Math.floor(response.statusCode / 100)).toBe(Math.floor(status / 100));
    }
  });
});

describe('Cache-Control', () => {
  it('is no-store on a success, a Problem and a 404', async () => {
    const { app } = await start();
    const ok = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key });
    const denied = await app.inject({ method: 'GET', url: '/api/v1/whoami' });
    const missing = await app.inject({ method: 'GET', url: '/api/v1/nope', headers: key });
    expect([ok.statusCode, denied.statusCode, missing.statusCode]).toEqual([200, 401, 404]);
    for (const response of [ok, denied, missing]) {
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
});
