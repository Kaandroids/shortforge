import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { problemSchema } from '../shared/problem.js';
import type { ApiFeature } from './api/index.js';
import { buildTestApp } from './test/app.js';
import { testConfig } from './test/config.js';

// The authentication matrix: every kind of route against every kind of credential. It runs
// against the stub authenticator; sessions and keys switch it to the real `authenticate`, and
// every issue that adds a session-only route adds its row.

const ORIGIN = testConfig().publicUrl;
const cookie = { cookie: 'sf_session=test-session' };
const key = { authorization: 'Bearer test-key' };
const ok = { 200: z.object({ ok: z.boolean() }) };

const SESSION_ONLY_DETAIL = 'This action needs a signed-in session; an API key cannot do it';

const matrixFeature: ApiFeature = {
  name: 'matrix',
  routes: (scope) => {
    const body = z.strictObject({ name: z.string().min(1) });
    const done = () => ({ ok: true });
    scope.get('/either', { schema: { summary: 'Either', response: ok } }, done);
    scope.post('/either', { schema: { summary: 'Either', body, response: ok } }, done);
    scope.get(
      '/only-session',
      { config: { auth: 'session' }, schema: { summary: 'Session', response: ok } },
      done,
    );
    for (const method of ['post', 'patch', 'delete'] as const) {
      scope[method](
        '/only-session',
        { config: { auth: 'session' }, schema: { summary: 'Session', body, response: ok } },
        done,
      );
    }
    scope.delete(
      '/only-session-bodyless',
      { config: { auth: 'session' }, schema: { summary: 'Session', response: ok } },
      done,
    );
    scope.post(
      '/limited-session',
      {
        config: { auth: 'session', limit: { max: 2, timeWindowMs: 60_000 } },
        schema: { summary: 'Limited', body, response: ok },
      },
      done,
    );
    return Promise.resolve();
  },
};

const publicFeature: ApiFeature = {
  name: 'matrix-public',
  routes: (scope) => {
    scope.post(
      '/session',
      {
        config: { auth: 'none' },
        schema: { summary: 'Public', body: z.strictObject({ name: z.string() }), response: ok },
      },
      () => ({ ok: true }),
    );
    return Promise.resolve();
  },
};

describe('the authentication matrix (stub authenticator)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    ({ app } = await buildTestApp({ features: [matrixFeature, publicFeature] }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  const call = (
    method: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string> = {},
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  const valid = { name: 'x' };

  describe.each([
    ['GET', '/either', undefined],
    ['POST', '/either', valid],
    ['GET', '/only-session', undefined],
    ['POST', '/only-session', valid],
    ['PATCH', '/only-session', valid],
    ['DELETE', '/only-session', valid],
    ['DELETE', '/only-session-bodyless', undefined],
  ] as const)('%s %s', (method, url, payload) => {
    const sessionOnly = url.startsWith('/only-session');
    const changes = method !== 'GET';

    it('answers 401 without a credential, before any Origin or session rule', async () => {
      const response = await call(method, url, { origin: 'https://evil.example' }, payload);
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.json<{ title: string }>().title).toBe('Authentication required');
    });

    it('lets a session with the site Origin through', async () => {
      const response = await call(method, url, { ...cookie, origin: ORIGIN }, payload);
      expect(response.statusCode).toBe(200);
    });

    it(
      changes
        ? 'refuses a session without Origin with 403 "Origin not allowed"'
        : 'lets a session read without Origin',
      async () => {
        const response = await call(method, url, cookie, payload);
        if (!changes) return expect(response.statusCode).toBe(200);
        expect(response.statusCode).toBe(403);
        const body = response.json<{ title: string; detail: string }>();
        expect(body.title).toBe('Origin not allowed');
        expect(body.detail).toBe("This request must come from this site's admin interface.");
        expect(response.headers['content-type']).toContain('application/problem+json');
        expect(problemSchema.safeParse(response.json()).success).toBe(true);
      },
    );

    it.each(['https://evil.example', 'null', `${ORIGIN}/`, `${ORIGIN}.evil.example`])(
      changes ? 'refuses a session with the Origin %s' : 'does not look at the Origin %s of a read',
      async (origin) => {
        const response = await call(method, url, { ...cookie, origin }, payload);
        expect(response.statusCode).toBe(changes ? 403 : 200);
      },
    );

    it(
      sessionOnly
        ? 'refuses a valid key with 403 and the fixed detail'
        : 'lets a valid key through without Origin',
      async () => {
        const response = await call(method, url, key, payload);
        if (!sessionOnly) return expect(response.statusCode).toBe(200);
        expect(response.statusCode).toBe(403);
        const body = response.json<{ type: string; title: string; detail: string }>();
        expect(body.type).toBe('urn:shortforge:problem:forbidden');
        expect(body.title).toBe('Forbidden');
        expect(body.detail).toBe(SESSION_ONLY_DETAIL);
        expect(problemSchema.safeParse(response.json()).success).toBe(true);
      },
    );

    it('lets a key with a foreign Origin through where keys are allowed', async () => {
      const response = await call(method, url, { ...key, origin: 'https://evil.example' }, payload);
      expect(response.statusCode).toBe(sessionOnly ? 403 : 200);
    });

    it('answers 401 for a bad or revoked key', async () => {
      const response = await call(method, url, { authorization: 'Bearer revoked-key' }, payload);
      expect(response.statusCode).toBe(401);
    });

    it('answers 401 for a bad key even with a valid cookie', async () => {
      const headers = { ...cookie, origin: ORIGIN, authorization: 'Bearer revoked-key' };
      const response = await call(method, url, headers, payload);
      expect(response.statusCode).toBe(401);
    });

    it('answers 401 for a Bearer header without a key, even with a valid cookie', async () => {
      const headers = { ...cookie, origin: ORIGIN, authorization: 'Bearer' };
      const response = await call(method, url, headers, payload);
      expect(response.statusCode).toBe(401);
    });

    it('lets the cookie decide when Authorization has another scheme', async () => {
      const headers = { ...cookie, origin: ORIGIN, authorization: 'Basic dXNlcjpwdw==' };
      const response = await call(method, url, headers, payload);
      expect(response.statusCode).toBe(200);
    });

    it('answers 401 for another scheme without a cookie', async () => {
      const response = await call(method, url, { authorization: 'Basic dXNlcjpwdw==' }, payload);
      expect(response.statusCode).toBe(401);
    });
  });

  describe('the key restriction comes before validation', () => {
    it.each(['POST', 'PATCH', 'DELETE'] as const)(
      'gives a key 403 on %s /only-session with an invalid body',
      async (method) => {
        const response = await call(method, '/only-session', key, { unknown: 1 });
        expect(response.statusCode).toBe(403);
        expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      },
    );

    it('gives a session with the site Origin the validation error instead', async () => {
      const response = await call('POST', '/only-session', { ...cookie, origin: ORIGIN }, {});
      expect(response.statusCode).toBe(400);
    });

    it('gives a failed key 401, not 403', async () => {
      const response = await call('POST', '/only-session', { authorization: 'Bearer nope' }, {});
      expect(response.statusCode).toBe(401);
    });

    it('refuses a foreign Origin before the validation error', async () => {
      const headers = { ...cookie, origin: 'https://evil.example' };
      const response = await call('POST', '/only-session', headers, {});
      expect(response.statusCode).toBe(403);
      expect(response.json<{ title: string }>().title).toBe('Origin not allowed');
    });

    it('applies the same hooks to the HEAD of a session-only GET', async () => {
      expect((await call('HEAD', '/only-session', key)).statusCode).toBe(403);
      expect((await call('HEAD', '/only-session')).statusCode).toBe(401);
      expect((await call('HEAD', '/only-session', cookie)).statusCode).toBe(200);
    });
  });

  describe('the limits count a request before the Origin rule refuses it', () => {
    it('answers 429 after two refused requests', async () => {
      const headers = { ...cookie, origin: 'https://evil.example' };
      expect((await call('POST', '/limited-session', headers, valid)).statusCode).toBe(403);
      expect((await call('POST', '/limited-session', headers, valid)).statusCode).toBe(403);
      expect((await call('POST', '/limited-session', headers, valid)).statusCode).toBe(429);
    });
  });

  describe('a public POST', () => {
    it('passes without Origin', async () => {
      expect((await call('POST', '/session', {}, valid)).statusCode).toBe(200);
    });

    it('passes with the site Origin', async () => {
      expect((await call('POST', '/session', { origin: ORIGIN }, valid)).statusCode).toBe(200);
    });

    it.each(['https://evil.example', 'null'])('refuses the Origin %s with 403', async (origin) => {
      const response = await call('POST', '/session', { origin }, valid);
      expect(response.statusCode).toBe(403);
      expect(response.json<{ title: string }>().title).toBe('Origin not allowed');
    });

    it('refuses a foreign Origin even with a cookie', async () => {
      const headers = { ...cookie, origin: 'https://evil.example' };
      expect((await call('POST', '/session', headers, valid)).statusCode).toBe(403);
    });
  });

  it('shows cookieAuth alone on session-only routes in the OpenAPI document', async () => {
    const response = await call('GET', '/openapi.json');
    const document = response.json<{
      security: unknown;
      paths: Record<string, Record<string, { security?: unknown }>>;
    }>();
    expect(document.paths['/only-session']?.['post']?.security).toEqual([{ cookieAuth: [] }]);
    expect(document.paths['/only-session']?.['get']?.security).toEqual([{ cookieAuth: [] }]);
    expect(document.paths['/either']?.['post']?.security).toBeUndefined();
    expect(document.paths['/session']?.['post']?.security).toEqual([]);
    expect(document.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
  });

  describe('the Origin is compared with the configured PUBLIC_URL', () => {
    it('follows PUBLIC_URL for session and public routes', async () => {
      const { app: other } = await buildTestApp({
        config: testConfig({ PUBLIC_URL: 'https://short.example' }),
        features: [matrixFeature, publicFeature],
      });
      const post = (url: string, headers: Record<string, string>) =>
        other.inject({ method: 'POST', url: `/api/v1${url}`, headers, payload: valid });
      const site = 'https://short.example';
      expect((await post('/only-session', { ...cookie, origin: site })).statusCode).toBe(200);
      expect((await post('/only-session', { ...cookie, origin: ORIGIN })).statusCode).toBe(403);
      expect((await post('/session', { origin: site })).statusCode).toBe(200);
      expect((await post('/session', { origin: ORIGIN })).statusCode).toBe(403);
      await other.close();
    });
  });
});
