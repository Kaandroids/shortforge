import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { userSchema } from '../../shared/accounts.js';
import { pagedResponseSchema } from '../../shared/pagination.js';
import { problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { bearerFor, createTestUser, fakePasswords, ORIGIN, signIn } from '../test/accounts.js';
import { expectContract } from '../test/contract.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAccounts, type Passwords } from './index.js';
import { apiKeys, sessions, users } from './schema.js';

// Distinctive values: none of them may appear in any log line.
const probePassword = 'probe-password-5c1d7e02';
const wrongPassword = 'probe-wrong-password-9b3a4f68';
const newPassword = 'probe-new-password-d4e8a1c7';

const SESSION_ONLY_DETAIL = 'This action needs a signed-in session; an API key cannot do it';
const pagedUsers = pagedResponseSchema(userSchema);

describe.skipIf(skipWithoutDatabase)('user management against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let log: ReturnType<typeof captureLogger>;
  let app: FastifyInstance;
  const passwords = fakePasswords();
  const apps: FastifyInstance[] = [];

  async function buildApp(withPasswords: Passwords = passwords): Promise<FastifyInstance> {
    const config = testConfig();
    const accounts = createAccounts({ db, config, passwords: withPasswords });
    const { app: built } = await buildTestApp({
      config,
      authenticate: accounts.authenticate,
      features: [accounts.feature],
    });
    await built.ready();
    apps.push(built);
    return built;
  }

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await Promise.all(apps.map((a) => a.close()));
    await testDb.drop();
  });
  beforeEach(async () => {
    log = captureLogger();
    setLogger(log.logger);
    await db.execute(sql`DELETE FROM users`);
    app = await buildApp();
  });
  afterEach(() => {
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain(wrongPassword);
    expect(text).not.toContain(newPassword);
    expect(text).not.toMatch(/sf_[A-Za-z0-9_-]{43}/);
    expect(text).not.toContain('$argon2id$');
  });

  async function signedIn(name?: string) {
    const u = await createTestUser(db, {
      password: probePassword,
      passwords,
      ...(name === undefined ? {} : { username: name }),
    });
    const cookie = await signIn(app, u.username, probePassword);
    return { ...u, cookie, headers: { cookie, origin: ORIGIN } };
  }

  const call = (
    method: 'GET' | 'POST' | 'DELETE',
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

  const events = (name: string) => log.lines.filter((l) => l['event'] === name);

  async function counts() {
    const [u, s, k] = await Promise.all([
      db.select().from(users),
      db.select().from(sessions),
      db.select().from(apiKeys),
    ]);
    return { users: u.length, sessions: s.length, apiKeys: k.length };
  }

  describe('GET /users', () => {
    it('lists users by username with the framework pagination and never a hash', async () => {
      const me = await signedIn('mia-lister');
      await createTestUser(db, { username: 'aaron-lister', passwords });
      await createTestUser(db, { username: 'zed-lister', passwords });
      const response = await call('GET', '/users?pageSize=2', me.headers);
      expectContract(response, 200, pagedUsers);
      const body = pagedUsers.parse(response.json());
      expect(body.items.map((u) => u.username)).toEqual(['aaron-lister', 'mia-lister']);
      expect(body).toMatchObject({ page: 1, pageSize: 2, totalItems: 3, totalPages: 2 });
      expect(Object.keys(body.items[0] ?? {}).sort()).toEqual([
        'createdAt',
        'id',
        'lastLoginAt',
        'username',
      ]);
      expect(response.body).not.toContain('argon2');
      expect(response.body).not.toContain('password');
      const second = pagedUsers.parse(
        (await call('GET', '/users?pageSize=2&page=2', me.headers)).json(),
      );
      expect(second.items.map((u) => u.username)).toEqual(['zed-lister']);
      // Signing in set the last sign-in; a user who never signed in has none.
      expect(body.items[0]?.lastLoginAt).toBeNull();
      expect(body.items[1]?.lastLoginAt).not.toBeNull();
    });

    it('is open to a key as well as a session, and refuses a bad page', async () => {
      const me = await signedIn();
      const key = await bearerFor(db, me.id);
      expectContract(await call('GET', '/users', key), 200, pagedUsers);
      expectContract(await call('GET', '/users?page=0', me.headers), 400);
      expectContract(await call('GET', '/users'), 401);
    });
  });

  describe('POST /users', () => {
    const body = (over: Record<string, unknown> = {}) => ({
      username: 'New.Person',
      password: newPassword,
      currentPassword: probePassword,
      ...over,
    });

    it('creates the user with 201, in lower case, who can then sign in; logs user.created', async () => {
      const me = await signedIn();
      const response = await call('POST', '/users', me.headers, body());
      expectContract(response, 201, userSchema);
      const created = userSchema.parse(response.json());
      expect(created.username).toBe('new.person');
      expect(created.lastLoginAt).toBeNull();
      expect(await signIn(app, 'new.person', newPassword)).toContain('=');
      expect(events('user.created').at(-1)).toMatchObject({
        actorId: me.id,
        actorUsername: me.username,
        targetUserId: created.id,
        targetUsername: 'new.person',
      });
    });

    it('answers 400 naming the field for an invalid username or password', async () => {
      const me = await signedIn();
      const bad = await call(
        'POST',
        '/users',
        me.headers,
        body({ username: 'a b', password: 'tiny-pw' }),
      );
      expectContract(bad, 400);
      expect(
        bad
          .json<{ errors: { field: string }[] }>()
          .errors.map((e) => e.field)
          .sort(),
      ).toEqual(['body.password', 'body.username']);
      expect(bad.body).not.toContain('tiny-pw');
      expectContract(await call('POST', '/users', me.headers, { username: 'abc' }), 400);
      expectContract(await call('POST', '/users', me.headers, body({ extra: true })), 400);
    });

    it('answers 409 on body.username for a taken name in any case', async () => {
      const me = await signedIn('taken-name');
      const response = await call('POST', '/users', me.headers, body({ username: 'TAKEN-name' }));
      expectContract(response, 409);
      expect(problemSchema.safeParse(response.json()).success).toBe(true);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.username',
      );
    });

    it('answers 400 on body.currentPassword for a wrong password and creates nobody', async () => {
      const me = await signedIn();
      const response = await call(
        'POST',
        '/users',
        me.headers,
        body({ currentPassword: wrongPassword }),
      );
      expectContract(response, 400);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
      expect((await counts()).users).toBe(1);
    });

    it('refuses a key with 403 and the fixed detail', async () => {
      const me = await signedIn();
      const response = await call('POST', '/users', await bearerFor(db, me.id), body());
      expectContract(response, 403);
      expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
    });
  });

  describe('DELETE /users/:id', () => {
    const del = (headers: Record<string, string>, id: string, password = probePassword) =>
      call('DELETE', `/users/${id}`, headers, { currentPassword: password });

    it('deletes the user with 204 and erases sessions and keys; logs user.deleted', async () => {
      const me = await signedIn();
      const other = await signedIn();
      await bearerFor(db, other.id);
      await bearerFor(db, other.id);
      await bearerFor(db, me.id);
      expect(await counts()).toEqual({ users: 2, sessions: 2, apiKeys: 3 });
      const response = await del(me.headers, other.id);
      expectContract(response, 204);
      expect(await counts()).toEqual({ users: 1, sessions: 1, apiKeys: 1 });
      expect((await call('GET', '/me', other.headers)).statusCode).toBe(401);
      expect(events('user.deleted').at(-1)).toMatchObject({
        actorId: me.id,
        actorUsername: me.username,
        targetUserId: other.id,
        targetUsername: other.username,
      });
    });

    it('answers 404 for an unknown id and 400 for a malformed one', async () => {
      const me = await signedIn();
      expectContract(await del(me.headers, '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11'), 404);
      expectContract(await del(me.headers, 'not-an-id'), 400);
    });

    it("answers 409 for the caller's own id and keeps the user", async () => {
      const me = await signedIn();
      const response = await del(me.headers, me.id);
      expectContract(response, 409);
      expect(response.json<{ detail: string }>().detail).toBe(
        'You cannot delete your own account.',
      );
      expect((await counts()).users).toBe(1);
    });

    it('answers 400 on body.currentPassword for a wrong password and deletes nobody', async () => {
      const me = await signedIn();
      const other = await signedIn();
      const response = await del(me.headers, other.id, wrongPassword);
      expectContract(response, 400);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
      expect((await counts()).users).toBe(2);
      expectContract(await call('DELETE', `/users/${other.id}`, me.headers), 400);
    });

    it('refuses a key with 403, also with an invalid body', async () => {
      const me = await signedIn();
      const other = await signedIn();
      const key = await bearerFor(db, me.id);
      const response = await call('DELETE', `/users/${other.id}`, key, { nonsense: 1 });
      expectContract(response, 403);
      expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      expect((await counts()).users).toBe(2);
    });

    it('leaves one user when two delete each other at the same moment', async () => {
      const a = await signedIn();
      const b = await signedIn();
      const [first, second] = await Promise.all([del(a.headers, b.id), del(b.headers, a.id)]);
      const [done, refused] = first.statusCode === 204 ? [first, second] : [second, first];
      expectContract(done, 204);
      expectContract(refused, 401);
      expect((await counts()).users).toBe(1);
    });

    it('lets a second user delete the first (all users are equal)', async () => {
      const a = await signedIn();
      const b = await signedIn();
      expectContract(await del(b.headers, a.id), 204);
    });
  });

  describe('POST /users/:id/password', () => {
    const reset = (
      headers: Record<string, string>,
      id: string,
      over: Record<string, unknown> = {},
    ) =>
      call('POST', `/users/${id}/password`, headers, {
        password: newPassword,
        currentPassword: probePassword,
        ...over,
      });

    it('resets with 204: old sessions and keys of the target stop, the new password works', async () => {
      const me = await signedIn();
      const target = await signedIn();
      const key = await bearerFor(db, target.id);
      expect((await call('GET', '/me', key)).statusCode).toBe(200);
      const response = await reset(me.headers, target.id);
      expectContract(response, 204);
      expect((await call('GET', '/me', target.headers)).statusCode).toBe(401);
      expect((await call('GET', '/me', key)).statusCode).toBe(401);
      // The caller's own session and the target's rows are kept.
      expect((await call('GET', '/me', me.headers)).statusCode).toBe(200);
      const fresh = await signIn(app, target.username, newPassword);
      expect((await call('GET', '/me', { cookie: fresh })).statusCode).toBe(200);
      expect(events('user.password_reset').at(-1)).toMatchObject({
        actorId: me.id,
        actorUsername: me.username,
        targetUserId: target.id,
        targetUsername: target.username,
        apiKeysRevoked: 1,
      });
    });

    it('keeps the keys of the target with revokeApiKeys false', async () => {
      const me = await signedIn();
      const target = await signedIn();
      const key = await bearerFor(db, target.id);
      const response = await reset(me.headers, target.id, { revokeApiKeys: false });
      expectContract(response, 204);
      expect((await call('GET', '/me', target.headers)).statusCode).toBe(401);
      expect((await call('GET', '/me', key)).statusCode).toBe(200);
      expect(events('user.password_reset').at(-1)).toMatchObject({ apiKeysRevoked: 0 });
    });

    it("answers 409 for the caller's own id and changes nothing", async () => {
      const me = await signedIn();
      const response = await reset(me.headers, me.id);
      expectContract(response, 409);
      expect(response.json<{ detail: string }>().detail).toBe(
        'Change your own password on the account screen.',
      );
      expect((await call('GET', '/me', me.headers)).statusCode).toBe(200);
      expect(await signIn(app, me.username, probePassword)).toContain('=');
    });

    it('answers 404 for an unknown id, 400 for a bad body, and 400 for a wrong own password', async () => {
      const me = await signedIn();
      const target = await signedIn();
      expectContract(await reset(me.headers, '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11'), 404);
      const short = await reset(me.headers, target.id, { password: 'tiny-pw' });
      expectContract(short, 400);
      expect(short.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('body.password');
      expectContract(await reset(me.headers, target.id, { revokeApiKeys: 'yes' }), 400);
      const wrong = await reset(me.headers, target.id, { currentPassword: wrongPassword });
      expectContract(wrong, 400);
      expect(wrong.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
      // Nothing changed for the target.
      expect((await call('GET', '/me', target.headers)).statusCode).toBe(200);
    });

    it('refuses a key with 403', async () => {
      const me = await signedIn();
      const target = await signedIn();
      const key = await bearerFor(db, me.id);
      const response = await call('POST', `/users/${target.id}/password`, key, {});
      expectContract(response, 403);
    });
  });

  describe('re-authentication and the username counter', () => {
    it('answers the 11th wrong password across the three routes 429 without verifying it', async () => {
      const verify = vi.fn((hash: string, password: string) =>
        Promise.resolve(hash === `$argon2id$fake$${password}`),
      );
      app = await buildApp({ ...passwords, verify });
      const me = await signedIn();
      const target = await signedIn();
      verify.mockClear();
      const attempt = [
        () =>
          call('POST', '/users', me.headers, {
            username: 'never-made',
            password: newPassword,
            currentPassword: wrongPassword,
          }),
        () => call('DELETE', `/users/${target.id}`, me.headers, { currentPassword: wrongPassword }),
        () =>
          call('POST', `/users/${target.id}/password`, me.headers, {
            password: newPassword,
            currentPassword: wrongPassword,
          }),
      ];
      // Correct sign-ins gave their attempts back: ten wrong passwords fill the counter.
      for (let i = 0; i < 10; i++)
        expectContract((await attempt[i % 3]?.()) as LightMyRequestResponse, 400);
      const limited = await attempt[1]?.();
      expectContract(limited as LightMyRequestResponse, 429);
      expect(limited?.headers['retry-after']).toBeDefined();
      expect(verify).toHaveBeenCalledTimes(10);
      expect((await counts()).users).toBe(2);
    });

    it('lets the right password through from an address without failures while sign-in failures fill the counter', async () => {
      const me = await signedIn();
      for (let i = 0; i < 10; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          payload: { username: me.username, password: wrongPassword },
          remoteAddress: `198.51.100.${i + 1}`,
        });
        expect(r.statusCode).toBe(401);
      }
      // The caller's address sent no wrong password: the action goes on.
      const made = await call('POST', '/users', me.headers, {
        username: 'made-anyway',
        password: newPassword,
        currentPassword: probePassword,
      });
      expectContract(made, 201, userSchema);
      // A wrong password over the full counter is the 429 of a refused attempt, not a 400.
      const wrong = await call('POST', '/users', me.headers, {
        username: 'never-made',
        password: newPassword,
        currentPassword: wrongPassword,
      });
      expectContract(wrong, 429);
      expect(Number(wrong.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      // Now the address has a failure: even the right password is refused.
      const after = await call('POST', '/users', me.headers, {
        username: 'never-made-2',
        password: newPassword,
        currentPassword: probePassword,
      });
      expectContract(after, 429);
      expect((await counts()).users).toBe(2);
    });

    it('cuts off a stolen session guessing from many /64s of one /48 after its first wrong guess', async () => {
      const verify = vi.fn((hash: string, password: string) =>
        Promise.resolve(hash === `$argon2id$fake$${password}`),
      );
      app = await buildApp({ ...passwords, verify });
      const me = await signedIn();
      for (let i = 0; i < 10; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          payload: { username: me.username, password: wrongPassword },
          remoteAddress: `198.51.100.${i + 1}`,
        });
        expect(r.statusCode).toBe(401);
      }
      verify.mockClear();
      for (let i = 1; i <= 30; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/v1/users',
          headers: me.headers,
          remoteAddress: `2001:db8:77:${i.toString(16)}::1`,
          payload: {
            username: `never-made-${i}`,
            password: newPassword,
            currentPassword: wrongPassword,
          },
        });
        expectContract(r, 429);
      }
      // Only the first guess of the /48 was verified; its mark refused all the others.
      expect(verify).toHaveBeenCalledTimes(1);
      expect((await counts()).users).toBe(1);
    });
  });

  describe('a reset that commits while the password check is under way', () => {
    const actorPassword = 'probe-actor-password-83c1f5aa';

    // The password check of the actor is held back until a reset of the actor has committed; the
    // action that it allowed must then be refused, and must change nothing.
    it.each([
      ['POST /users', 'users'],
      ['POST /me/api-keys', 'apiKeys'],
      ['DELETE /users/:id', 'users'],
      ['POST /users/:id/password', 'hash'],
    ] as const)('refuses %s with 401 and changes nothing', async (route, changed) => {
      let armed = false;
      let reached: () => void = () => undefined;
      const hasReached = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      app = await buildApp({
        ...passwords,
        verify: async (hash, password) => {
          if (armed && password === actorPassword) {
            reached();
            await gate;
          }
          return hash === `$argon2id$fake$${password}`;
        },
      });
      const actor = await createTestUser(db, { password: actorPassword, passwords });
      const actorHeaders = {
        cookie: await signIn(app, actor.username, actorPassword),
        origin: ORIGIN,
      };
      const resetter = await signedIn();
      const victim = await createTestUser(db, { password: probePassword, passwords });
      const before = await counts();
      log.lines.length = 0;
      armed = true;
      const own = { currentPassword: actorPassword };
      const pending = {
        'POST /users': () =>
          call('POST', '/users', actorHeaders, {
            username: 'made-too-late',
            password: newPassword,
            ...own,
          }),
        'POST /me/api-keys': () =>
          call('POST', '/me/api-keys', actorHeaders, { name: 'too late', ...own }),
        'DELETE /users/:id': () => call('DELETE', `/users/${victim.id}`, actorHeaders, own),
        'POST /users/:id/password': () =>
          call('POST', `/users/${victim.id}/password`, actorHeaders, {
            password: newPassword,
            ...own,
          }),
      }[route]();
      await hasReached;
      const reset = await call('POST', `/users/${actor.id}/password`, resetter.headers, {
        password: newPassword,
        currentPassword: probePassword,
      });
      expectContract(reset, 204);
      release();
      expectContract(await pending, 401);

      const after = await counts();
      if (changed === 'apiKeys') expect(after.apiKeys).toBe(before.apiKeys);
      if (changed === 'users') expect(after.users).toBe(before.users);
      if (changed === 'hash') {
        expect(await signIn(app, victim.username, probePassword)).toContain('=');
      }
      expect(events('user.created')).toHaveLength(0);
      expect(events('apikey.created')).toHaveLength(0);
      expect(events('user.deleted')).toHaveLength(0);
    });
  });

  it('answers 401 in the contract form without a credential on the four routes', async () => {
    const id = '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11';
    expectContract(await call('GET', '/users'), 401);
    expectContract(await call('POST', '/users', {}, {}), 401);
    expectContract(await call('DELETE', `/users/${id}`, {}, {}), 401);
    expectContract(await call('POST', `/users/${id}/password`, {}, {}), 401);
  });

  describe('the OpenAPI document', () => {
    interface Operation {
      summary?: string;
      security?: unknown;
      responses: Record<string, { content?: Record<string, { schema: unknown }> }>;
    }
    async function operations() {
      const response = await call('GET', '/openapi.json');
      return response.json<{ paths: Record<string, Record<string, Operation>> }>().paths;
    }

    it('describes the four routes with summaries and their answers', async () => {
      const paths = await operations();
      const list = paths['/users']?.['get'];
      const add = paths['/users']?.['post'];
      const remove = paths['/users/{id}']?.['delete'];
      const reset = paths['/users/{id}/password']?.['post'];
      for (const operation of [list, add, remove, reset]) {
        expect(operation?.summary).toBeTruthy();
      }
      expect(list?.security).toBeUndefined();
      for (const operation of [add, remove, reset]) {
        expect(operation?.security).toEqual([{ cookieAuth: [] }]);
      }
      const paged = JSON.stringify(list?.responses['200']?.content?.['application/json']?.schema);
      expect(paged).toContain('User');
      expect(paged).toContain('totalPages');
      expect(
        JSON.stringify(add?.responses['201']?.content?.['application/json']?.schema),
      ).toContain('User');
      expect(remove?.responses['204']).toBeDefined();
      expect(reset?.responses['204']).toBeDefined();
      expect(remove?.responses['204']?.content).toBeUndefined();
      expect(reset?.responses['204']?.content).toBeUndefined();
    });
  });
});
