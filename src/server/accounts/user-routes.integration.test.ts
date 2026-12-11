import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { userSchema } from '../../shared/accounts.js';
import { pagedResponseSchema } from '../../shared/pagination.js';
import { problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { bearerFor, createTestUser, fakePasswords, ORIGIN, signIn } from '../test/accounts.js';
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
      expect(response.statusCode).toBe(200);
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
      expect((await call('GET', '/users', key)).statusCode).toBe(200);
      expect((await call('GET', '/users?page=0', me.headers)).statusCode).toBe(400);
      expect((await call('GET', '/users')).statusCode).toBe(401);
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
      expect(response.statusCode).toBe(201);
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
      expect(bad.statusCode).toBe(400);
      expect(
        bad
          .json<{ errors: { field: string }[] }>()
          .errors.map((e) => e.field)
          .sort(),
      ).toEqual(['body.password', 'body.username']);
      expect(bad.body).not.toContain('tiny-pw');
      expect((await call('POST', '/users', me.headers, { username: 'abc' })).statusCode).toBe(400);
      expect((await call('POST', '/users', me.headers, body({ extra: true }))).statusCode).toBe(
        400,
      );
    });

    it('answers 409 on body.username for a taken name in any case', async () => {
      const me = await signedIn('taken-name');
      const response = await call('POST', '/users', me.headers, body({ username: 'TAKEN-name' }));
      expect(response.statusCode).toBe(409);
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
      expect(response.statusCode).toBe(400);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
      expect((await counts()).users).toBe(1);
    });

    it('refuses a key with 403 and the fixed detail', async () => {
      const me = await signedIn();
      const response = await call('POST', '/users', await bearerFor(db, me.id), body());
      expect(response.statusCode).toBe(403);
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
      expect(response.statusCode).toBe(204);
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
      expect((await del(me.headers, '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11')).statusCode).toBe(404);
      expect((await del(me.headers, 'not-an-id')).statusCode).toBe(400);
    });

    it("answers 409 for the caller's own id and keeps the user", async () => {
      const me = await signedIn();
      const response = await del(me.headers, me.id);
      expect(response.statusCode).toBe(409);
      expect(response.json<{ detail: string }>().detail).toBe(
        'You cannot delete your own account.',
      );
      expect((await counts()).users).toBe(1);
    });

    it('answers 400 on body.currentPassword for a wrong password and deletes nobody', async () => {
      const me = await signedIn();
      const other = await signedIn();
      const response = await del(me.headers, other.id, wrongPassword);
      expect(response.statusCode).toBe(400);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
      expect((await counts()).users).toBe(2);
      expect((await call('DELETE', `/users/${other.id}`, me.headers)).statusCode).toBe(400);
    });

    it('refuses a key with 403, also with an invalid body', async () => {
      const me = await signedIn();
      const other = await signedIn();
      const key = await bearerFor(db, me.id);
      const response = await call('DELETE', `/users/${other.id}`, key, { nonsense: 1 });
      expect(response.statusCode).toBe(403);
      expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      expect((await counts()).users).toBe(2);
    });

    it('leaves one user when two delete each other at the same moment', async () => {
      const a = await signedIn();
      const b = await signedIn();
      const [first, second] = await Promise.all([del(a.headers, b.id), del(b.headers, a.id)]);
      expect([first.statusCode, second.statusCode].sort()).toEqual([204, 401]);
      expect((await counts()).users).toBe(1);
    });

    it('lets a second user delete the first (all users are equal)', async () => {
      const a = await signedIn();
      const b = await signedIn();
      expect((await del(b.headers, a.id)).statusCode).toBe(204);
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
      expect(response.statusCode).toBe(204);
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
        count: 1,
      });
    });

    it('keeps the keys of the target with revokeApiKeys false', async () => {
      const me = await signedIn();
      const target = await signedIn();
      const key = await bearerFor(db, target.id);
      const response = await reset(me.headers, target.id, { revokeApiKeys: false });
      expect(response.statusCode).toBe(204);
      expect((await call('GET', '/me', target.headers)).statusCode).toBe(401);
      expect((await call('GET', '/me', key)).statusCode).toBe(200);
      expect(events('user.password_reset').at(-1)).toMatchObject({ count: 0 });
    });

    it("answers 409 for the caller's own id and changes nothing", async () => {
      const me = await signedIn();
      const response = await reset(me.headers, me.id);
      expect(response.statusCode).toBe(409);
      expect(response.json<{ detail: string }>().detail).toBe(
        'Change your own password on the account screen.',
      );
      expect((await call('GET', '/me', me.headers)).statusCode).toBe(200);
      expect(await signIn(app, me.username, probePassword)).toContain('=');
    });

    it('answers 404 for an unknown id, 400 for a bad body, and 400 for a wrong own password', async () => {
      const me = await signedIn();
      const target = await signedIn();
      expect((await reset(me.headers, '2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11')).statusCode).toBe(
        404,
      );
      const short = await reset(me.headers, target.id, { password: 'tiny-pw' });
      expect(short.statusCode).toBe(400);
      expect(short.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('body.password');
      expect((await reset(me.headers, target.id, { revokeApiKeys: 'yes' })).statusCode).toBe(400);
      const wrong = await reset(me.headers, target.id, { currentPassword: wrongPassword });
      expect(wrong.statusCode).toBe(400);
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
      expect(response.statusCode).toBe(403);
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
      // The sign-in used one attempt of ten, and the second user's another belongs to its name.
      for (let i = 0; i < 9; i++) expect((await attempt[i % 3]?.())?.statusCode).toBe(400);
      const limited = await attempt[0]?.();
      expect(limited?.statusCode).toBe(429);
      expect(limited?.headers['retry-after']).toBeDefined();
      expect(verify).toHaveBeenCalledTimes(9);
      expect((await counts()).users).toBe(2);
    });
  });

  it('describes the four routes in the OpenAPI document, with cookie authentication on three', async () => {
    const response = await call('GET', '/openapi.json');
    const document = response.json<{
      paths: Record<string, Record<string, { security?: unknown }>>;
    }>();
    expect(document.paths['/users']?.['get']).toBeDefined();
    expect(document.paths['/users']?.['get']?.security).toBeUndefined();
    expect(document.paths['/users']?.['post']?.security).toEqual([{ cookieAuth: [] }]);
    expect(document.paths['/users/{id}']?.['delete']?.security).toEqual([{ cookieAuth: [] }]);
    expect(document.paths['/users/{id}/password']?.['post']?.security).toEqual([
      { cookieAuth: [] },
    ]);
  });
});
