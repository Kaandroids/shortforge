import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { problemSchema } from '../shared/problem.js';
import { createAccounts } from './accounts/index.js';
import type { ApiFeature } from './api/index.js';
import { createLinks } from './links/index.js';
import { createRedirect } from './redirect/index.js';
import { createStats } from './stats/index.js';
import {
  createSetupGate,
  runMigrations,
  setLogger,
  siteFeature,
  type Config,
  type Db,
} from './operations/index.js';
import { buildTestApp } from './test/app.js';
import { bearerFor, createTestUser, fakePasswords, signIn } from './test/accounts.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

// The authentication matrix: every kind of route against every kind of credential. Credentials
// are real: the cookies come from `POST /session`, the API keys from `createApiKey`, and both are
// checked by the accounts `authenticate`. Every issue that adds a session-only route adds its row.

const ORIGIN = testConfig().publicUrl;
let cookie = { cookie: '' };
let key = { authorization: '' };
/** A key that was valid and has been revoked. */
let revokedKey = { authorization: '' };
const unknownKey = { authorization: `Bearer sf_${'a'.repeat(43)}` };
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

describe.skipIf(skipWithoutDatabase)('the authentication matrix', () => {
  let testDb: TestDatabase;
  let db: Db;
  let app: FastifyInstance;
  const passwords = fakePasswords();
  const users: { id: string; username: string; password: string }[] = [];
  const cookies: string[] = [];

  async function buildMatrixApp(config: Config, features: ApiFeature[]) {
    const accounts = createAccounts({ db, config, passwords });
    const { app: built } = await buildTestApp({
      config,
      authenticate: accounts.authenticate,
      features: [accounts.feature, ...features],
    });
    await built.ready();
    return built;
  }

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    const config = testConfig();
    const site = siteFeature({
      db,
      config,
      setup: createSetupGate({ db, hasUsers: () => Promise.resolve(true) }),
      createUser: () => Promise.reject(new Error('not used')),
    });
    const linksFeature = createLinks({ db, config, fetchTitle: () => Promise.resolve(null) });
    const statsFeature = createStats({
      db,
      config,
      log: captureLogger().logger,
      countries: { country: () => null },
    });
    app = await buildMatrixApp(config, [
      matrixFeature,
      site,
      linksFeature.feature,
      statsFeature.feature,
    ]);
    // All users are equal: the session rows run for a first and a second user.
    for (let n = 0; n < 2; n++) {
      const created = await createTestUser(db, { passwords });
      users.push(created);
      cookies.push(await signIn(app, created.username, created.password));
    }
    key = await bearerFor(db, users[0]?.id ?? '', 'matrix');
    revokedKey = await bearerFor(db, users[0]?.id ?? '', 'revoked');
    // The key is revoked through the API, as a person would: cookie and Origin of the first user.
    const owner = { cookie: cookies[0] ?? '', origin: ORIGIN };
    const listed = await app.inject({ method: 'GET', url: '/api/v1/me/api-keys', headers: owner });
    const revokedId = listed
      .json<{ items: { id: string; name: string }[] }>()
      .items.find((item) => item.name === 'revoked')?.id;
    if (revokedId === undefined) throw new Error('the key to revoke is not listed');
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/me/api-keys/${revokedId}`,
      headers: owner,
    });
    if (revoked.statusCode !== 204) throw new Error(`revoking answered ${revoked.statusCode}`);
  });
  afterAll(async () => {
    await app.close();
    await testDb.drop();
  });
  beforeEach(() => {
    cookie = { cookie: cookies[0] ?? '' };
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

  describe('YOURLS-style credentials as parameters', () => {
    it('refuses username and password in the query with 400, before authentication, with no session', async () => {
      const user = users[0];
      if (user === undefined) throw new Error('no user');
      const query = `username=${encodeURIComponent(user.username)}&password=${encodeURIComponent(user.password)}`;
      const response = await call('GET', `/me?${query}`);
      expect(response.statusCode).toBe(400);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.body).not.toContain(user.password);
    });

    it('does not accept them in a JSON body of a session-only POST without a cookie', async () => {
      const user = users[0];
      if (user === undefined) throw new Error('no user');
      const keyCount = async (): Promise<number> =>
        Number((await db.execute(sql`select count(*) as n from api_keys`)).rows[0]?.n);
      const before = await keyCount();
      const response = await call(
        'POST',
        '/me/api-keys',
        {},
        { username: user.username, password: user.password, name: 'sneaky' },
      );
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await keyCount()).toBe(before);
    });
  });

  describe.each([[0], [1]])('signed in as user %i', (index) => {
    beforeEach(() => {
      cookie = { cookie: cookies[index] ?? '' };
    });

    describe.each([
      ['GET', '/either', undefined],
      ['POST', '/either', valid],
      ['GET', '/only-session', undefined],
      ['POST', '/only-session', valid],
      ['PATCH', '/only-session', valid],
      ['DELETE', '/only-session', valid],
      ['DELETE', '/only-session-bodyless', undefined],
      ['PATCH', '/site', { siteName: 'x' }],
      ['GET', '/about', undefined],
    ] as const)('%s %s', (method, url, payload) => {
      const sessionOnly = url.startsWith('/only-session') || url === '/site' || url === '/about';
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
        changes
          ? 'refuses a session with the Origin %s'
          : 'does not look at the Origin %s of a read',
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
        const response = await call(
          method,
          url,
          { ...key, origin: 'https://evil.example' },
          payload,
        );
        expect(response.statusCode).toBe(sessionOnly ? 403 : 200);
      });

      it('answers 401 for a revoked key, an unknown key and a malformed one', async () => {
        for (const bad of [revokedKey, unknownKey, { authorization: 'Bearer test-key' }]) {
          const response = await call(method, url, bad, payload);
          expect(response.statusCode).toBe(401);
        }
      });

      it('answers 401 for a bad key even with a valid cookie', async () => {
        const headers = { ...cookie, origin: ORIGIN, ...revokedKey };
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
  });

  describe.each([[0], [1]])('GET /links (session or key), signed in as user %i', (index) => {
    const own = () => ({ cookie: cookies[index] ?? '' });

    it('answers 401 without a credential', async () => {
      const response = await call('GET', '/links', { origin: 'https://evil.example' });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    });

    it('lets a session through, with or without an Origin', async () => {
      expect((await call('GET', '/links', { ...own(), origin: ORIGIN })).statusCode).toBe(200);
      expect((await call('GET', '/links', own())).statusCode).toBe(200);
      expect(
        (await call('GET', '/links', { ...own(), origin: 'https://evil.example' })).statusCode,
      ).toBe(200);
    });

    it('lets a valid key through without Origin, and with a foreign one', async () => {
      const bearer = await bearerFor(db, users[index]?.id ?? '');
      expect((await call('GET', '/links', bearer)).statusCode).toBe(200);
      expect(
        (await call('GET', '/links', { ...bearer, origin: 'https://evil.example' })).statusCode,
      ).toBe(200);
    });

    it('answers 401 for a revoked, unknown or malformed key, even with a valid cookie', async () => {
      for (const bad of [revokedKey, unknownKey, { authorization: 'Bearer test-key' }]) {
        expect((await call('GET', '/links', bad)).statusCode).toBe(401);
        expect((await call('GET', '/links', { ...own(), ...bad })).statusCode).toBe(401);
      }
    });

    it('lets the cookie decide when Authorization has another scheme', async () => {
      const headers = { ...own(), authorization: 'Basic dXNlcjpwdw==' };
      expect((await call('GET', '/links', headers)).statusCode).toBe(200);
      expect(
        (await call('GET', '/links', { authorization: 'Basic dXNlcjpwdw==' })).statusCode,
      ).toBe(401);
    });

    it('answers 401 before it looks at the query', async () => {
      expect((await call('GET', '/links?page=0')).statusCode).toBe(401);
      expect((await call('GET', '/links?page=0', own())).statusCode).toBe(400);
    });
  });

  describe.each([[0], [1]])(
    'GET /links/{id}/stats and GET /stats (session or key), signed in as user %i',
    (index) => {
      const own = () => ({ cookie: cookies[index] ?? '' });
      let id = 0;
      beforeAll(async () => {
        const made = await call(
          'POST',
          '/links',
          { ...own(), origin: ORIGIN },
          { url: `https://example.test/stats-matrix-${index}`, keyword: `statsmatrix${index}` },
        );
        id = made.json<{ id: number }>().id;
      });
      const urls = () => [`/links/${id}/stats`, '/stats'];

      it('answers 401 without a credential, before it looks at the query', async () => {
        for (const url of urls()) {
          const response = await call('GET', url, { origin: 'https://evil.example' });
          expect(response.statusCode).toBe(401);
          expect(response.headers['www-authenticate']).toBe('Bearer');
          expect((await call('GET', `${url}?from=nope`)).statusCode).toBe(401);
          expect((await call('GET', `${url}?from=nope`, own())).statusCode).toBe(400);
        }
      });

      it('lets a session through, with or without an Origin', async () => {
        for (const url of urls()) {
          expect((await call('GET', url, { ...own(), origin: ORIGIN })).statusCode).toBe(200);
          expect((await call('GET', url, own())).statusCode).toBe(200);
          expect(
            (await call('GET', url, { ...own(), origin: 'https://evil.example' })).statusCode,
          ).toBe(200);
        }
      });

      it('lets a valid key through without Origin, and with a foreign one', async () => {
        const bearer = await bearerFor(db, users[index]?.id ?? '');
        for (const url of urls()) {
          expect((await call('GET', url, bearer)).statusCode).toBe(200);
          expect(
            (await call('GET', url, { ...bearer, origin: 'https://evil.example' })).statusCode,
          ).toBe(200);
        }
      });

      it('answers 401 for a revoked, unknown or malformed key, even with a valid cookie', async () => {
        for (const url of urls()) {
          for (const bad of [revokedKey, unknownKey, { authorization: 'Bearer test-key' }]) {
            expect((await call('GET', url, bad)).statusCode).toBe(401);
            expect((await call('GET', url, { ...own(), ...bad })).statusCode).toBe(401);
          }
        }
      });

      it('lets the cookie decide when Authorization has another scheme', async () => {
        for (const url of urls()) {
          const headers = { ...own(), authorization: 'Basic dXNlcjpwdw==' };
          expect((await call('GET', url, headers)).statusCode).toBe(200);
          expect((await call('GET', url, { authorization: 'Basic dXNlcjpwdw==' })).statusCode).toBe(
            401,
          );
        }
      });

      it('lets each user read the statistics of the link of the other', async () => {
        const other = cookies[index === 0 ? 1 : 0] ?? '';
        const theirs = await call(
          'POST',
          '/links',
          { cookie: other, origin: ORIGIN },
          { url: `https://example.test/stats-theirs-${index}` },
        );
        const theirId = theirs.json<{ id: number }>().id;
        expect((await call('GET', `/links/${theirId}/stats`, own())).statusCode).toBe(200);
      });
    },
  );

  describe('GET /public/stats/{keyword} (public)', () => {
    // Each call comes from its own address: the public limit counts per address.
    let next = 0;
    const read = (headers: Record<string, string>, url = '/public/stats/matrixpublic') => {
      next += 1;
      return app.inject({
        method: 'GET',
        url: `/api/v1${url}`,
        headers,
        remoteAddress: `198.51.101.${next}`,
      });
    };
    beforeAll(async () => {
      await call(
        'POST',
        '/links',
        { cookie: cookies[0] ?? '', origin: ORIGIN },
        { url: 'https://example.test/matrix-public', keyword: 'matrixpublic' },
      );
    });

    it('answers the same 200 with no credential, a session, a key, a revoked key and a bad key', async () => {
      const credentials: Record<string, string>[] = [
        {},
        { cookie: cookies[0] ?? '' },
        { ...key },
        { ...revokedKey },
        { ...unknownKey },
        { ...unknownKey, cookie: cookies[0] ?? '' },
        { authorization: 'Basic dXNlcjpwdw==' },
        { origin: 'https://evil.example' },
      ];
      const bodies = new Set<string>();
      for (const headers of credentials) {
        const response = await read(headers);
        expect(response.statusCode, JSON.stringify(Object.keys(headers))).toBe(200);
        expect(response.headers['set-cookie']).toBeUndefined();
        bodies.add(response.body);
      }
      expect(bodies.size).toBe(1);
    });

    it('counts against the public limit of its address', async () => {
      const headers = { cookie: cookies[0] ?? '' };
      const send = () =>
        app.inject({
          method: 'GET',
          url: '/api/v1/public/stats/matrixpublic',
          headers,
          remoteAddress: '198.51.102.9',
        });
      for (let i = 0; i < 120; i++) expect((await send()).statusCode).toBe(200);
      expect((await send()).statusCode).toBe(429);
    });

    it('is in the OpenAPI document without security', async () => {
      const document = (await call('GET', '/openapi.json')).json<{
        paths: Record<string, Record<string, { security?: unknown }>>;
      }>();
      expect(document.paths['/public/stats/{keyword}']?.['get']?.security).toEqual([]);
    });
  });

  describe.each([[0], [1]])('the link routes (session or key), signed in as user %i', (index) => {
    const own = () => ({ cookie: cookies[index] ?? '' });
    const withOrigin = () => ({ ...own(), origin: ORIGIN });
    let id = 0;
    beforeAll(async () => {
      const made = await call('POST', '/links', withOrigin(), {
        url: `https://example.test/matrix-${index}`,
        keyword: `matrix${index}`,
      });
      id = made.json<{ id: number }>().id;
    });
    const routes = [
      ['GET', `/links/expand?keyword=matrix${index}`, undefined, false],
      ['GET', '/links/{id}', undefined, false],
      ['POST', '/links', { url: 'https://example.test/matrix-new' }, true],
      ['PATCH', '/links/{id}', { title: 'Matrix' }, true],
      ['DELETE', '/links/{id}', undefined, true],
    ] as const;

    it.each(routes)(
      '%s %s answers 401 without a credential, before anything else',
      async (method, path, payload) => {
        const url = path.replace('{id}', String(id));
        const response = await call(method, url, { origin: 'https://evil.example' }, payload);
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer');
      },
    );

    it.each(routes)(
      '%s %s answers 401 for a revoked, unknown or malformed key, even with a valid cookie',
      async (method, path, payload) => {
        const url = path.replace('{id}', String(id));
        for (const bad of [revokedKey, unknownKey, { authorization: 'Bearer test-key' }]) {
          expect((await call(method, url, bad, payload)).statusCode).toBe(401);
          expect((await call(method, url, { ...withOrigin(), ...bad }, payload)).statusCode).toBe(
            401,
          );
        }
      },
    );

    it.each(routes.filter((route) => route[3]))(
      '%s %s answers 403 for a session without a matching Origin',
      async (method, path, payload) => {
        const url = path.replace('{id}', String(id));
        for (const headers of [own(), { ...own(), origin: 'https://evil.example' }]) {
          const response = await call(method, url, headers, payload);
          expect(response.statusCode).toBe(403);
          expect(response.json<{ title: string }>().title).toBe('Origin not allowed');
        }
      },
    );

    it.each(routes.filter((route) => !route[3]))(
      '%s %s lets a session through with or without an Origin',
      async (method, path, payload) => {
        const url = path.replace('{id}', String(id));
        for (const headers of [own(), withOrigin(), { ...own(), origin: 'https://evil.example' }]) {
          expect((await call(method, url, headers, payload)).statusCode).toBe(200);
        }
      },
    );

    it('lets a valid key use every state-changing route without Origin, and with a foreign one', async () => {
      const bearer = await bearerFor(db, users[index]?.id ?? '');
      const foreign = { ...bearer, origin: 'https://evil.example' };
      expect((await call('PATCH', `/links/${id}`, bearer, { title: 'By key' })).statusCode).toBe(
        200,
      );
      expect((await call('PATCH', `/links/${id}`, foreign, { title: 'By key 2' })).statusCode).toBe(
        200,
      );
      const created = await call('POST', '/links', foreign, {
        url: `https://example.test/key-${index}`,
      });
      expect(created.statusCode).toBe(201);
      const removed = await call('DELETE', `/links/${created.json<{ id: number }>().id}`, bearer);
      expect(removed.statusCode).toBe(204);
    });

    it('lets the cookie decide when Authorization has another scheme', async () => {
      const headers = { ...withOrigin(), authorization: 'Basic dXNlcjpwdw==' };
      expect((await call('GET', `/links/${id}`, headers)).statusCode).toBe(200);
      expect(
        (await call('GET', `/links/${id}`, { authorization: 'Basic dXNlcjpwdw==' })).statusCode,
      ).toBe(401);
    });

    it('answers 401 before it looks at the body, and 400 for a signed-in caller', async () => {
      expect((await call('POST', '/links', { origin: ORIGIN }, { url: 5 })).statusCode).toBe(401);
      expect((await call('POST', '/links', withOrigin(), { url: 5 })).statusCode).toBe(400);
      expect((await call('PATCH', '/links/x', withOrigin(), {})).statusCode).toBe(400);
    });

    it('lets each user edit and delete the link of the other', async () => {
      const otherIndex = index === 0 ? 1 : 0;
      const theirs = await call(
        'POST',
        '/links',
        { cookie: cookies[otherIndex] ?? '', origin: ORIGIN },
        {
          url: `https://example.test/theirs-${index}`,
        },
      );
      const theirId = theirs.json<{ id: number }>().id;
      expect(
        (await call('PATCH', `/links/${theirId}`, withOrigin(), { title: 'Mine now' })).statusCode,
      ).toBe(200);
      expect((await call('DELETE', `/links/${theirId}`, withOrigin())).statusCode).toBe(204);
    });
  });

  describe('GET /me (session or key)', () => {
    it('answers 401 without a credential, and the user for a session', async () => {
      expect((await call('GET', '/me')).statusCode).toBe(401);
      const response = await call('GET', '/me', cookie);
      expect(response.statusCode).toBe(200);
      expect(response.json<{ username: string }>().username).toBe(users[0]?.username);
    });

    it('answers the second user for their session', async () => {
      const response = await call('GET', '/me', { cookie: cookies[1] ?? '' });
      expect(response.json<{ username: string }>().username).toBe(users[1]?.username);
    });

    it('needs no Origin for a read, and refuses a bad key even with a valid cookie', async () => {
      expect(
        (await call('GET', '/me', { ...cookie, origin: 'https://evil.example' })).statusCode,
      ).toBe(200);
      expect((await call('GET', '/me', { ...cookie, ...unknownKey })).statusCode).toBe(401);
      expect(
        (await call('GET', '/me', { ...cookie, authorization: 'Basic dXNlcjpwdw==' })).statusCode,
      ).toBe(200);
    });
  });

  describe('DELETE /session (session only)', () => {
    let fresh: string;
    beforeEach(async () => {
      fresh = await signIn(app, users[0]?.username ?? '', users[0]?.password ?? '');
    });
    const del = (headers: Record<string, string>) => call('DELETE', '/session', headers);

    it('answers 401 without a credential, before any Origin rule', async () => {
      const response = await del({ origin: 'https://evil.example' });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    });

    it('refuses a session without the site Origin, and keeps the session', async () => {
      expect((await del({ cookie: fresh })).statusCode).toBe(403);
      expect((await del({ cookie: fresh, origin: 'https://evil.example' })).statusCode).toBe(403);
      expect((await call('GET', '/me', { cookie: fresh })).statusCode).toBe(200);
    });

    it('refuses a valid key with the fixed detail, a bad key with 401', async () => {
      const refused = await del({ ...key });
      expect(refused.statusCode).toBe(403);
      expect(refused.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      expect((await del(revokedKey)).statusCode).toBe(401);
      expect((await del({ cookie: fresh, origin: ORIGIN, ...unknownKey })).statusCode).toBe(401);
      expect((await call('GET', '/me', { cookie: fresh })).statusCode).toBe(200);
    });

    it('signs out with the site Origin, and lets the cookie decide next to Basic', async () => {
      const response = await del({
        cookie: fresh,
        origin: ORIGIN,
        authorization: 'Basic dXNlcjpwdw==',
      });
      expect(response.statusCode).toBe(204);
      expect((await call('GET', '/me', { cookie: fresh })).statusCode).toBe(401);
    });

    it('lets the second user sign out too', async () => {
      const second = await signIn(app, users[1]?.username ?? '', users[1]?.password ?? '');
      expect((await del({ cookie: second, origin: ORIGIN })).statusCode).toBe(204);
    });
  });

  describe.each([[0], [1]])('the API key routes, signed in as user %i', (index) => {
    const own = () => ({ cookie: cookies[index] ?? '' });
    const withOrigin = () => ({ ...own(), origin: ORIGIN });
    const password = () => users[index]?.password ?? '';
    const createBody = () => ({ name: 'matrix', currentPassword: password() });
    const target = '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11';
    const rows = [
      ['GET', '/me/api-keys', false],
      ['POST', '/me/api-keys', true],
      ['DELETE', `/me/api-keys/${target}`, true],
    ] as const;

    describe.each(rows)('%s %s', (method, url, sessionOnly) => {
      const payload = () => (method === 'POST' ? createBody() : undefined);
      // A passing request: 200 for the list, 201 for a creation, 404 for the unknown key id.
      const passing = method === 'GET' ? 200 : method === 'POST' ? 201 : 404;

      it('answers 401 without a credential', async () => {
        const response = await call(method, url, { origin: 'https://evil.example' }, payload());
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer');
      });

      it('lets a session with the site Origin through', async () => {
        const response = await call(method, url, withOrigin(), payload());
        expect(response.statusCode).toBe(passing);
      });

      it('refuses a session without Origin or with a foreign one on a state change', async () => {
        if (method === 'GET') return;
        expect((await call(method, url, own(), payload())).statusCode).toBe(403);
        const foreign = { ...own(), origin: 'https://evil.example' };
        expect((await call(method, url, foreign, payload())).statusCode).toBe(403);
      });

      it(
        sessionOnly
          ? 'refuses a valid key with 403 and the fixed detail, also with an invalid body'
          : 'lets a valid key through without Origin',
        async () => {
          const bearer = await bearerFor(db, users[index]?.id ?? '');
          const response = await call(method, url, bearer, sessionOnly ? { bad: 1 } : undefined);
          if (!sessionOnly) return expect(response.statusCode).toBe(200);
          expect(response.statusCode).toBe(403);
          expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
        },
      );

      it('answers 401 for a revoked or unknown key, even with a valid cookie', async () => {
        const bad = method === 'POST' ? {} : undefined;
        expect((await call(method, url, revokedKey, bad)).statusCode).toBe(401);
        expect((await call(method, url, { ...withOrigin(), ...revokedKey }, bad)).statusCode).toBe(
          401,
        );
        expect((await call(method, url, { ...withOrigin(), ...unknownKey }, bad)).statusCode).toBe(
          401,
        );
      });

      it('lets the cookie decide when Authorization has another scheme', async () => {
        const headers = { ...withOrigin(), authorization: 'Basic dXNlcjpwdw==' };
        expect((await call(method, url, headers, payload())).statusCode).toBe(passing);
      });
    });
  });

  describe.each([[0], [1]])('the user routes, signed in as user %i', (index) => {
    const own = () => ({ cookie: cookies[index] ?? '' });
    const withOrigin = () => ({ ...own(), origin: ORIGIN });
    const password = () => users[index]?.password ?? '';
    const unknown = '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11';
    let made = 0;
    const rows = [
      ['GET', '/users', false],
      ['POST', '/users', true],
      ['DELETE', `/users/${unknown}`, true],
      ['POST', `/users/${unknown}/password`, true],
    ] as const;

    describe.each(rows)('%s %s', (method, url, sessionOnly) => {
      const payload = () => {
        if (method === 'GET') return undefined;
        if (url === '/users') {
          made += 1;
          return {
            username: `matrix-made-${index}-${made}`,
            password: 'a-long-enough-password',
            currentPassword: password(),
          };
        }
        if (method === 'DELETE') return { currentPassword: password() };
        return { password: 'a-long-enough-password', currentPassword: password() };
      };
      // A passing request: 200 for the list, 201 for a creation, 404 for the unknown user id.
      const passing = method === 'GET' ? 200 : url === '/users' ? 201 : 404;

      it('answers 401 without a credential', async () => {
        const response = await call(method, url, { origin: 'https://evil.example' }, payload());
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer');
      });

      it('lets a session with the site Origin through', async () => {
        const response = await call(method, url, withOrigin(), payload());
        expect(response.statusCode).toBe(passing);
      });

      it('refuses a session without Origin or with a foreign one on a state change', async () => {
        if (method === 'GET') return;
        expect((await call(method, url, own(), payload())).statusCode).toBe(403);
        const foreign = { ...own(), origin: 'https://evil.example' };
        expect((await call(method, url, foreign, payload())).statusCode).toBe(403);
      });

      it(
        sessionOnly
          ? 'refuses a valid key with 403 and the fixed detail, also with an invalid body'
          : 'lets a valid key through without Origin',
        async () => {
          const bearer = await bearerFor(db, users[index]?.id ?? '');
          const response = await call(method, url, bearer, sessionOnly ? { bad: 1 } : undefined);
          if (!sessionOnly) return expect(response.statusCode).toBe(200);
          expect(response.statusCode).toBe(403);
          expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
        },
      );

      it('answers 401 for a revoked or unknown key, even with a valid cookie', async () => {
        const bad = method === 'GET' ? undefined : {};
        expect((await call(method, url, revokedKey, bad)).statusCode).toBe(401);
        expect((await call(method, url, { ...withOrigin(), ...revokedKey }, bad)).statusCode).toBe(
          401,
        );
        expect((await call(method, url, { ...withOrigin(), ...unknownKey }, bad)).statusCode).toBe(
          401,
        );
      });

      it('lets the cookie decide when Authorization has another scheme', async () => {
        const headers = { ...withOrigin(), authorization: 'Basic dXNlcjpwdw==' };
        expect((await call(method, url, headers, payload())).statusCode).toBe(passing);
      });
    });
  });

  // The route rotates the caller's cookie and signs the other sessions out, so every test signs a
  // new user in and the shared cookies of the other rows stay valid.
  describe.each([[0], [1]])('PATCH /me/password, signed in as user %i', () => {
    const newPassword = 'a-new-long-enough-password';
    let owner: { id: string; username: string; password: string; cookie: string };
    let signIns = 0;
    beforeEach(async () => {
      const created = await createTestUser(db, { passwords });
      // Sign-in is limited per address: each one comes from its own.
      signIns += 1;
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/session',
        payload: { username: created.username, password: created.password },
        remoteAddress: `203.0.113.${signIns}`,
      });
      expect(response.statusCode).toBe(201);
      const cookieValue = /^([^=]+=[^;]*)/.exec(String(response.headers['set-cookie']))?.[1];
      owner = { ...created, cookie: cookieValue ?? '' };
    });
    const patch = (headers: Record<string, string>, payload: unknown) =>
      call('PATCH', '/me/password', headers, payload);
    const body = () => ({ currentPassword: owner.password, newPassword });

    it('answers 401 without a credential', async () => {
      const response = await patch({ origin: 'https://evil.example' }, body());
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    });

    it('refuses a session without Origin or with a foreign one, and changes nothing', async () => {
      expect((await patch({ cookie: owner.cookie }, body())).statusCode).toBe(403);
      const foreign = { cookie: owner.cookie, origin: 'https://evil.example' };
      expect((await patch(foreign, body())).statusCode).toBe(403);
      expect((await call('GET', '/me', { cookie: owner.cookie })).statusCode).toBe(200);
    });

    it('refuses a valid key with 403 and the fixed detail, also with an invalid body', async () => {
      const bearer = await bearerFor(db, owner.id);
      const response = await patch(bearer, { bad: 1 });
      expect(response.statusCode).toBe(403);
      expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
    });

    it('answers 401 for a revoked or unknown key, even with a valid cookie', async () => {
      const headers = { cookie: owner.cookie, origin: ORIGIN };
      expect((await patch(revokedKey, {})).statusCode).toBe(401);
      expect((await patch({ ...headers, ...revokedKey }, {})).statusCode).toBe(401);
      expect((await patch({ ...headers, ...unknownKey }, {})).statusCode).toBe(401);
    });

    it('lets a session with the site Origin through, and the cookie decide next to Basic', async () => {
      const headers = {
        cookie: owner.cookie,
        origin: ORIGIN,
        authorization: 'Basic dXNlcjpwdw==',
      };
      expect((await patch(headers, body())).statusCode).toBe(204);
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
      const response = await call('POST', '/only-session', unknownKey, {});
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

  describe('a public POST (the real POST /session)', () => {
    // Wrong credentials: a request that passes the Origin rule ends in the sign-in's own 401.
    const credentials = { username: 'nobody-here', password: 'not-a-password' };
    // Each request comes from its own address: sign-in is limited to 10 per address.
    let next = 0;
    const call = (
      method: 'POST',
      url: string,
      headers: Record<string, string>,
      payload: unknown,
    ) => {
      next += 1;
      return app.inject({
        method,
        url: `/api/v1${url}`,
        headers,
        remoteAddress: `198.51.100.${next}`,
        payload: payload as Record<string, unknown>,
      });
    };

    it('passes the Origin rule without Origin', async () => {
      expect((await call('POST', '/session', {}, credentials)).statusCode).toBe(401);
    });

    it('passes the Origin rule with the site Origin', async () => {
      const response = await call('POST', '/session', { origin: ORIGIN }, credentials);
      expect(response.statusCode).toBe(401);
    });

    it.each(['https://evil.example', 'null'])('refuses the Origin %s with 403', async (origin) => {
      const response = await call('POST', '/session', { origin }, credentials);
      expect(response.statusCode).toBe(403);
      expect(response.json<{ title: string }>().title).toBe('Origin not allowed');
    });

    it('refuses a foreign Origin even with a cookie', async () => {
      const headers = { ...cookie, origin: 'https://evil.example' };
      expect((await call('POST', '/session', headers, credentials)).statusCode).toBe(403);
    });
  });

  describe('a public path (GET /<keyword>)', () => {
    let publicApp: FastifyInstance;
    let redirectIdle: () => Promise<void>;

    beforeAll(async () => {
      const config = testConfig();
      const accounts = createAccounts({ db, config, passwords });
      const links = createLinks({ db, config, fetchTitle: () => Promise.resolve(null) });
      await links.createLink(
        { url: 'https://example.test/matrix', keyword: 'matrix-path' },
        { actor: { id: users[0]?.id ?? '', username: users[0]?.username ?? '' } },
      );
      const { logger } = captureLogger();
      const stats = createStats({ db, config, log: logger });
      const redirect = createRedirect({ db, config, clicks: stats, log: logger });
      redirectIdle = () => redirect.clicksIdle();
      ({ app: publicApp } = await buildTestApp({
        config,
        authenticate: accounts.authenticate,
        features: [accounts.feature, links.feature],
        redirect,
      }));
      await publicApp.ready();
    });
    afterAll(async () => {
      await redirectIdle();
      await publicApp.close();
    });

    it('redirects the same with no credential, a session, a key, a revoked key and a bad key, and sets no cookie', async () => {
      const credentials: Record<string, string>[] = [
        {},
        { cookie: cookies[0] ?? '' },
        { ...key },
        { ...revokedKey },
        { ...unknownKey },
        { ...unknownKey, cookie: cookies[0] ?? '' },
        { authorization: 'Basic dXNlcjpwYXNz' },
      ];
      for (const headers of credentials) {
        const response = await publicApp.inject({
          method: 'GET',
          url: '/matrix-path',
          headers,
        });
        expect(response.statusCode, JSON.stringify(Object.keys(headers))).toBe(302);
        expect(response.headers['location']).toBe('https://example.test/matrix');
        expect(response.headers['set-cookie']).toBeUndefined();
      }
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
      const other = await buildMatrixApp(testConfig({ PUBLIC_URL: 'https://short.example' }), [
        matrixFeature,
      ]);
      const secure = await signIn(other, users[0]?.username ?? '', users[0]?.password ?? '');
      expect(secure.startsWith('__Host-sf_session=')).toBe(true);
      const post = (url: string, headers: Record<string, string>) =>
        other.inject({
          method: 'POST',
          url: `/api/v1${url}`,
          headers,
          payload: url === '/session' ? { username: 'nobody-here', password: 'x' } : valid,
        });
      const site = 'https://short.example';
      const withCookie = { cookie: secure };
      expect((await post('/only-session', { ...withCookie, origin: site })).statusCode).toBe(200);
      expect((await post('/only-session', { ...withCookie, origin: ORIGIN })).statusCode).toBe(403);
      expect((await post('/session', { origin: site })).statusCode).toBe(401);
      expect((await post('/session', { origin: ORIGIN })).statusCode).toBe(403);
      await other.close();
    });
  });
});
