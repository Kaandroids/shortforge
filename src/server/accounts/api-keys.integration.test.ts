import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeySchema, createdApiKeySchema, meSchema } from '../../shared/accounts.js';
import { problem, problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { bearerFor, createTestUser, fakePasswords, ORIGIN, signIn } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAccounts, createApiKey } from './index.js';
import type { Passwords } from './passwords.js';
import { apiKeys } from './schema.js';
import { sha256Hex } from './tokens.js';

// Distinctive values: none of them may appear in any log line.
const probePassword = 'probe-password-7be41c90';
const wrongPassword = 'probe-wrong-password-2a6d8f13';

const SESSION_ONLY_DETAIL = 'This action needs a signed-in session; an API key cannot do it';
const KEY_PATTERN = /^sf_[A-Za-z0-9_-]{43}$/;
const MINUTE = 60_000;

describe.skipIf(skipWithoutDatabase)('API keys against PostgreSQL', () => {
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
    vi.useRealTimers();
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain(wrongPassword);
    expect(text).not.toMatch(/sf_[A-Za-z0-9_-]{43}/);
    expect(text).not.toContain('$argon2id$');
  });

  const user = () => createTestUser(db, { password: probePassword, passwords });

  /** A signed-in user: their cookie header with the site Origin. */
  async function signedIn() {
    const u = await user();
    const cookie = await signIn(app, u.username, probePassword);
    return { ...u, headers: { cookie, origin: ORIGIN } };
  }

  const call = (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    headers: Record<string, string> = {},
    payload?: unknown,
    remoteAddress?: string,
  ) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  const create = (headers: Record<string, string>, name = 'ci', currentPassword = probePassword) =>
    call('POST', '/me/api-keys', headers, { name, currentPassword });

  describe('the api_keys table', () => {
    const validHash = 'a'.repeat(64);

    async function insert(
      userId: string,
      over: { hash?: string; prefix?: string; name?: string } = {},
    ) {
      await db.insert(apiKeys).values({
        userId,
        name: over.name ?? 'n',
        keyHash: over.hash ?? validHash,
        keyPrefix: over.prefix ?? 'sf_abcde',
        createdAt: new Date(),
      });
    }

    it('refuses a hash of another form, a bad prefix, an empty or long name, a duplicate hash', async () => {
      const u = await user();
      await expect(insert(u.id, { hash: 'sf_notahash' })).rejects.toThrow();
      await expect(insert(u.id, { hash: 'A'.repeat(64) })).rejects.toThrow();
      await expect(insert(u.id, { prefix: 'sf_abcd' })).rejects.toThrow();
      await expect(insert(u.id, { prefix: 'xx_abcde' })).rejects.toThrow();
      await expect(insert(u.id, { name: '' })).rejects.toThrow();
      await expect(insert(u.id, { name: 'x'.repeat(65) })).rejects.toThrow();
      await insert(u.id, { name: 'x'.repeat(64) });
      await expect(insert(u.id)).rejects.toThrow();
    });

    it('removes the keys of a user with the user (cascade)', async () => {
      const u = await user();
      await createApiKey(db, { userId: u.id, name: 'one' }, { actor: null });
      await createApiKey(db, { userId: u.id, name: 'two' }, { actor: null });
      await db.execute(sql`DELETE FROM users WHERE id = ${u.id}`);
      const rows = await db.select().from(apiKeys);
      expect(rows).toHaveLength(0);
    });

    it('has an index on user_id and no column for the key itself', async () => {
      const indexes = await testDb.database.pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'api_keys'`,
      );
      expect(indexes.rows.map((r) => r.indexname)).toContain('api_keys_user_id_idx');
      const columns = await testDb.database.pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'api_keys'`,
      );
      expect(columns.rows.map((r) => r.column_name).sort()).toEqual(
        [
          'created_at',
          'id',
          'key_hash',
          'key_prefix',
          'last_used_at',
          'name',
          'revoked_at',
          'user_id',
        ].sort(),
      );
    });
  });

  describe('POST /me/api-keys', () => {
    it('answers 201 with the list fields and the full key, and stores only hash and prefix', async () => {
      const u = await signedIn();
      const response = await create(u.headers, 'deploy');
      expect(response.statusCode).toBe(201);
      const body = response.json<{ key: string; id: string; prefix: string }>();
      expect(createdApiKeySchema.safeParse(body).success).toBe(true);
      expect(body.key).toMatch(KEY_PATTERN);
      expect(body).toMatchObject({ name: 'deploy', lastUsedAt: null, revokedAt: null });
      expect(body.prefix).toBe(body.key.slice(0, 8));
      const [row] = await db.select().from(apiKeys);
      expect(row?.keyHash).toBe(sha256Hex(body.key));
      expect(row?.keyPrefix).toBe(body.key.slice(0, 8));
      expect(row?.userId).toBe(u.id);
      expect(JSON.stringify(row)).not.toContain(body.key);
    });

    it('accepts names of 1 and 64 characters, refuses 0 and 65, naming body.name', async () => {
      const u = await signedIn();
      expect((await create(u.headers, 'x')).statusCode).toBe(201);
      expect((await create(u.headers, 'é'.repeat(64))).statusCode).toBe(201);
      for (const name of ['', 'x'.repeat(65)]) {
        const response = await create(u.headers, name);
        expect(response.statusCode).toBe(400);
        expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('body.name');
      }
      expect(
        (await call('POST', '/me/api-keys', u.headers, { name: 5, currentPassword: 'x' }))
          .statusCode,
      ).toBe(400);
    });

    it.each([
      ['a control character', 'a\u0000b'],
      ['a newline', 'line\nbreak'],
      ['a tab', 'a\tb'],
      ['a right-to-left override', 'ab\u202Ecd'],
      ['a left-to-right embedding', '\u202Aab'],
      ['a bidi isolate', 'a\u2066b'],
      ['a pop directional isolate', 'a\u2069b'],
    ])('refuses a name with %s, naming body.name', async (_label, name) => {
      const u = await signedIn();
      const response = await create(u.headers, name);
      expect(response.statusCode).toBe(400);
      expect(response.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('body.name');
      expect(await db.select().from(apiKeys)).toHaveLength(0);
    });

    it('accepts ordinary names with spaces, accents and emoji', async () => {
      const u = await signedIn();
      for (const name of ['CI deploy', 'café', 'robot 🤖', 'ключ']) {
        expect((await create(u.headers, name)).statusCode).toBe(201);
      }
    });

    it('refuses unknown fields and a missing currentPassword with 400', async () => {
      const u = await signedIn();
      const extra = await call('POST', '/me/api-keys', u.headers, {
        name: 'a',
        currentPassword: probePassword,
        extra: 1,
      });
      expect(extra.statusCode).toBe(400);
      const missing = await call('POST', '/me/api-keys', u.headers, { name: 'a' });
      expect(missing.statusCode).toBe(400);
      expect(missing.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe(
        'body.currentPassword',
      );
    });

    it('answers a wrong currentPassword 400 on body.currentPassword and creates nothing', async () => {
      const u = await signedIn();
      const response = await create(u.headers, 'ci', wrongPassword);
      expect(response.statusCode).toBe(400);
      expect(problemSchema.safeParse(response.json()).success).toBe(true);
      expect(response.json<{ errors: unknown[] }>().errors).toEqual([
        { field: 'body.currentPassword', message: 'The current password is wrong' },
      ]);
      expect(await db.select().from(apiKeys)).toHaveLength(0);
    });

    it('writes apikey.created with the key id and name and never the key', async () => {
      const u = await signedIn();
      const body = (await create(u.headers, 'audit me')).json<{ id: string; key: string }>();
      const event = log.lines.find((l) => l['event'] === 'apikey.created');
      expect(event).toMatchObject({
        actorId: u.id,
        actorUsername: u.username,
        keyId: body.id,
        keyName: 'audit me',
      });
      expect(JSON.stringify(log.lines)).not.toContain(body.key);
    });
  });

  describe('re-authentication and the username counter', () => {
    it('counts a wrong password and answers the 11th wrong one 429 without verifying it', async () => {
      const verify = vi.fn((hash: string, password: string) =>
        Promise.resolve(hash === `$argon2id$fake$${password}`),
      );
      const spied: Passwords = { ...passwords, verify };
      app = await buildApp(spied);
      const u = await user();
      const cookie = await signIn(app, u.username, probePassword);
      const headers = { cookie, origin: ORIGIN };
      verify.mockClear();
      for (let i = 0; i < 10; i++) {
        // The correct sign-in above gave its attempt back, so ten wrong ones fill the counter.
        expect((await create(headers, 'ci', wrongPassword)).statusCode).toBe(400);
      }
      const limited = await create(headers, 'ci', wrongPassword);
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
      expect(verify).toHaveBeenCalledTimes(10);
      // Even the right password is refused from the address that sent the wrong ones.
      expect((await create(headers)).statusCode).toBe(429);
      expect(verify).toHaveBeenCalledTimes(10);
    });

    it('lets a correct password through from an address without failures while the counter is full', async () => {
      const u = await user();
      const cookie = await signIn(app, u.username, probePassword);
      const headers = { cookie, origin: ORIGIN };
      // Another address fills the username counter with wrong sign-ins.
      for (let i = 0; i < 10; i++) {
        const r = await call(
          'POST',
          '/session',
          {},
          { username: u.username, password: wrongPassword },
          `198.51.100.${i + 1}`,
        );
        expect(r.statusCode).toBe(401);
      }
      const attacker = await call(
        'POST',
        '/session',
        {},
        { username: u.username, password: wrongPassword },
        '198.51.100.1',
      );
      expect(attacker.statusCode).toBe(429);
      // The caller's own address has no failure: the right password still creates the key.
      expect((await create(headers)).statusCode).toBe(201);
      // A wrong one over the full counter gets the 429 of a refused attempt, and marks the address.
      const wrongOver = await create(headers, 'ci', wrongPassword);
      expect(wrongOver.statusCode).toBe(429);
      expect(Number(wrongOver.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect((await create(headers)).statusCode).toBe(429);
    });

    it('gives the attempt back when the hashing queue is full (503), so load never uses the budget', async () => {
      let full = true;
      const busy: Passwords = {
        ...passwords,
        verify: (hash, password) =>
          full ? Promise.reject(problem.unavailable()) : passwords.verify(hash, password),
      };
      app = await buildApp(busy);
      const u = await user();
      full = false;
      const cookie = await signIn(app, u.username, probePassword);
      const headers = { cookie, origin: ORIGIN };
      full = true;
      for (let i = 0; i < 15; i++) {
        expect((await create(headers)).statusCode).toBe(503);
      }
      full = false;
      expect((await create(headers)).statusCode).toBe(201);
    });

    it('gives a correct password back, so correct creations never use up the budget', async () => {
      const u = await signedIn();
      for (let i = 0; i < 15; i++) {
        expect((await create(u.headers, `k${i}`)).statusCode).toBe(201);
      }
    });

    it('shares the counter with sign-in', async () => {
      const u = await user();
      const cookie = await signIn(app, u.username, probePassword);
      for (let i = 0; i < 8; i++) {
        const r = await call(
          'POST',
          '/session',
          {},
          { username: u.username, password: wrongPassword },
          `198.51.100.${i + 1}`,
        );
        expect(r.statusCode).toBe(401);
      }
      const headers = { cookie, origin: ORIGIN };
      // Eight wrong sign-ins and two wrong current passwords fill the ten.
      expect((await create(headers, 'ci', wrongPassword)).statusCode).toBe(400);
      expect((await create(headers, 'ci', wrongPassword)).statusCode).toBe(400);
      expect((await create(headers, 'ci', wrongPassword)).statusCode).toBe(429);
    });

    it('counts per user: another user is not limited by the first', async () => {
      const a = await signedIn();
      for (let i = 0; i < 10; i++) await create(a.headers, 'ci', wrongPassword);
      expect((await create(a.headers, 'ci', wrongPassword)).statusCode).toBe(429);
      const b = await signedIn();
      expect((await create(b.headers)).statusCode).toBe(201);
    });
  });

  describe('GET /me/api-keys', () => {
    it('lists the caller keys newest first with revoked ones, and never the key', async () => {
      const u = await signedIn();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-01T10:00:00Z'));
      const first = (await create(u.headers, 'first')).json<{ id: string; key: string }>();
      vi.setSystemTime(new Date('2026-11-02T10:00:00Z'));
      const second = (await create(u.headers, 'second')).json<{ id: string; key: string }>();
      vi.setSystemTime(new Date('2026-11-03T10:00:00Z'));
      await call('DELETE', `/me/api-keys/${first.id}`, u.headers);
      const response = await call('GET', '/me/api-keys', u.headers);
      expect(response.statusCode).toBe(200);
      const items = response.json<{
        items: { id: string; name: string; revokedAt: string | null }[];
      }>().items;
      expect(items.map((i) => i.name)).toEqual(['second', 'first']);
      expect(items[1]?.revokedAt).toBe('2026-11-03T10:00:00.000Z');
      expect(items[0]?.revokedAt).toBeNull();
      for (const item of items) expect(apiKeySchema.safeParse(item).success).toBe(true);
      const text = response.body;
      expect(text).not.toContain(first.key);
      expect(text).not.toContain(second.key);
      expect(text).not.toContain('"key"');
    });

    it('shows only the keys of the caller', async () => {
      const a = await signedIn();
      const b = await signedIn();
      await create(a.headers, 'mine');
      await create(b.headers, 'theirs');
      const items = (await call('GET', '/me/api-keys', a.headers)).json<{
        items: { name: string }[];
      }>().items;
      expect(items.map((i) => i.name)).toEqual(['mine']);
    });

    it('is open to a key as well, and answers 401 without a credential', async () => {
      const u = await signedIn();
      await create(u.headers, 'one');
      const bearer = await bearerFor(db, u.id);
      const response = await call('GET', '/me/api-keys', bearer);
      expect(response.statusCode).toBe(200);
      expect(response.json<{ items: unknown[] }>().items).toHaveLength(2);
      expect((await call('GET', '/me/api-keys')).statusCode).toBe(401);
    });
  });

  describe('DELETE /me/api-keys/:id', () => {
    it('answers 204, sets revoked_at, and the key is refused at once with 401', async () => {
      const u = await signedIn();
      const created = (await create(u.headers, 'gone')).json<{ id: string; key: string }>();
      const bearer = { authorization: `Bearer ${created.key}` };
      expect((await call('GET', '/me', bearer)).statusCode).toBe(200);
      const response = await call('DELETE', `/me/api-keys/${created.id}`, u.headers);
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      const refused = await call('GET', '/me', bearer);
      expect(refused.statusCode).toBe(401);
      expect(refused.json<{ title: string }>().title).toBe('Authentication required');
      expect(refused.headers['www-authenticate']).toBe('Bearer');
      const [row] = await db.select().from(apiKeys);
      expect(row?.revokedAt).not.toBeNull();
    });

    it('revoking a revoked key answers 204 and keeps the first time', async () => {
      const u = await signedIn();
      const created = (await create(u.headers)).json<{ id: string }>();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-03T10:00:00Z'));
      expect((await call('DELETE', `/me/api-keys/${created.id}`, u.headers)).statusCode).toBe(204);
      vi.setSystemTime(new Date('2026-11-04T10:00:00Z'));
      expect((await call('DELETE', `/me/api-keys/${created.id}`, u.headers)).statusCode).toBe(204);
      const [row] = await db.select().from(apiKeys);
      expect(row?.revokedAt?.toISOString()).toBe('2026-11-03T10:00:00.000Z');
      const events = log.lines.filter((l) => l['event'] === 'apikey.revoked');
      expect(events).toHaveLength(1);
    });

    it("answers 404 for another user's key, and leaves it working", async () => {
      const a = await signedIn();
      const b = await signedIn();
      const created = (await create(a.headers)).json<{ id: string; key: string }>();
      const response = await call('DELETE', `/me/api-keys/${created.id}`, b.headers);
      expect(response.statusCode).toBe(404);
      expect(problemSchema.safeParse(response.json()).success).toBe(true);
      const bearer = { authorization: `Bearer ${created.key}` };
      expect((await call('GET', '/me', bearer)).statusCode).toBe(200);
    });

    it('answers 404 for an unknown id and 400 for a malformed one', async () => {
      const u = await signedIn();
      const unknown = await call(
        'DELETE',
        '/me/api-keys/2f6b1c52-8f35-4c1e-9d0a-0f4c6b2f9a11',
        u.headers,
      );
      expect(unknown.statusCode).toBe(404);
      const malformed = await call('DELETE', '/me/api-keys/not-a-uuid', u.headers);
      expect(malformed.statusCode).toBe(400);
      expect(malformed.json<{ errors: { field: string }[] }>().errors[0]?.field).toBe('params.id');
    });

    it('writes apikey.revoked with the key id and name', async () => {
      const u = await signedIn();
      const created = (await create(u.headers, 'bye')).json<{ id: string }>();
      await call('DELETE', `/me/api-keys/${created.id}`, u.headers);
      expect(log.lines.find((l) => l['event'] === 'apikey.revoked')).toMatchObject({
        actorId: u.id,
        keyId: created.id,
        keyName: 'bye',
      });
    });
  });

  describe('bearer authentication', () => {
    it('lets a valid key read GET /me without an Origin', async () => {
      const u = await user();
      const bearer = await bearerFor(db, u.id);
      const response = await call('GET', '/me', bearer);
      expect(response.statusCode).toBe(200);
      expect(meSchema.safeParse(response.json()).success).toBe(true);
      expect(response.json<{ username: string }>().username).toBe(u.username);
    });

    it('takes the scheme in any case and refuses other shapes with 401', async () => {
      const u = await user();
      const { authorization } = await bearerFor(db, u.id);
      const key = authorization.slice('Bearer '.length);
      expect((await call('GET', '/me', { authorization: `bEaReR ${key}` })).statusCode).toBe(200);
      for (const bad of [
        `Bearer  ${key}`,
        `Bearer ${key} `.trimEnd() + 'x',
        `Bearer ${key.slice(1)}`,
        `Bearer x${key.slice(1)}`,
        `Bearer ${key.replace('sf_', 'xx_')}`,
        'Bearer',
        'Bearer ',
        `Bearer ${key} ${key}`,
        `Bearer\t${key}`,
      ]) {
        const response = await call('GET', '/me', { authorization: bad });
        expect(response.statusCode, bad).toBe(401);
        expect(response.json<{ title: string }>().title).toBe('Authentication required');
      }
    });

    it('answers 401 for a well-formed key nobody holds', async () => {
      const response = await call('GET', '/me', { authorization: `Bearer sf_${'a'.repeat(43)}` });
      expect(response.statusCode).toBe(401);
    });

    it('does not fall back to a valid cookie when the bearer fails', async () => {
      const u = await signedIn();
      const bad = { ...u.headers, authorization: `Bearer sf_${'a'.repeat(43)}` };
      expect((await call('GET', '/me', bad)).statusCode).toBe(401);
      const revoked = (await create(u.headers)).json<{ id: string; key: string }>();
      await call('DELETE', `/me/api-keys/${revoked.id}`, u.headers);
      const withRevoked = { ...u.headers, authorization: `Bearer ${revoked.key}` };
      expect((await call('GET', '/me', withRevoked)).statusCode).toBe(401);
    });

    it('ignores another scheme, so the cookie decides', async () => {
      const u = await signedIn();
      const headers = { ...u.headers, authorization: 'Basic dXNlcjpwdw==' };
      expect((await call('GET', '/me', headers)).statusCode).toBe(200);
    });

    it('refuses a key in the query string with 400 and ignores one in the body with 401', async () => {
      const u = await user();
      const { authorization } = await bearerFor(db, u.id);
      const key = authorization.slice('Bearer '.length);
      for (const name of ['api_key', 'key', 'token', 'x']) {
        const response = await call('GET', `/me?${name}=${key}`);
        expect(response.statusCode, name).toBe(400);
        expect(response.body).not.toContain(key);
      }
      const withHeader = await call('GET', `/me?key=${key}`, { authorization });
      expect(withHeader.statusCode).toBe(400);
      const inBody = await call(
        'POST',
        '/me/api-keys',
        {},
        { name: 'a', currentPassword: 'x', key },
      );
      expect(inBody.statusCode).toBe(401);
    });

    it('stops working with its user (cascade) and keeps working across other users', async () => {
      const a = await user();
      const b = await user();
      const ka = await bearerFor(db, a.id);
      const kb = await bearerFor(db, b.id);
      await db.execute(sql`DELETE FROM users WHERE id = ${a.id}`);
      expect((await call('GET', '/me', ka)).statusCode).toBe(401);
      expect((await call('GET', '/me', kb)).json<{ id: string }>().id).toBe(b.id);
    });

    it('is not an error when the user is signed in elsewhere: each caller sees its own keys', async () => {
      const a = await signedIn();
      const bearer = await bearerFor(db, a.id, 'k');
      const b = await signedIn();
      await create(b.headers, 'other');
      const items = (await call('GET', '/me/api-keys', bearer)).json<{
        items: { name: string }[];
      }>().items;
      expect(items.map((i) => i.name)).toEqual(['k']);
    });
  });

  describe('the key restriction', () => {
    it('gives a key 403 with the fixed detail on POST and DELETE /me/api-keys, before validation', async () => {
      const u = await user();
      const bearer = await bearerFor(db, u.id);
      const post = await call('POST', '/me/api-keys', bearer, { unknown: 1 });
      expect(post.statusCode).toBe(403);
      expect(post.json<{ type: string; title: string; detail: string }>()).toMatchObject({
        type: 'urn:shortforge:problem:forbidden',
        title: 'Forbidden',
        detail: SESSION_ONLY_DETAIL,
      });
      const del = await call('DELETE', '/me/api-keys/not-a-uuid', bearer);
      expect(del.statusCode).toBe(403);
      expect(del.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      expect(await db.select().from(apiKeys)).toHaveLength(1);
    });

    it('gives a failed or revoked key 401, not 403', async () => {
      const u = await signedIn();
      const created = (await create(u.headers)).json<{ id: string; key: string }>();
      await call('DELETE', `/me/api-keys/${created.id}`, u.headers);
      const revoked = { authorization: `Bearer ${created.key}` };
      expect((await call('POST', '/me/api-keys', revoked, {})).statusCode).toBe(401);
      expect((await call('DELETE', `/me/api-keys/${created.id}`, revoked)).statusCode).toBe(401);
    });

    it('counts no attempt for a key that was refused', async () => {
      const u = await signedIn();
      const bearer = await bearerFor(db, u.id);
      for (let i = 0; i < 12; i++) {
        await call('POST', '/me/api-keys', bearer, { name: 'a', currentPassword: wrongPassword });
      }
      expect((await create(u.headers)).statusCode).toBe(201);
    });

    it('needs the site Origin for a session, and refuses a foreign one', async () => {
      const u = await signedIn();
      const noOrigin = { cookie: u.headers.cookie };
      expect((await create(noOrigin)).statusCode).toBe(403);
      expect((await create({ ...noOrigin, origin: 'https://evil.example' })).statusCode).toBe(403);
      expect(await db.select().from(apiKeys)).toHaveLength(0);
    });
  });

  describe('last_used_at', () => {
    it('is written at most once a minute per key', async () => {
      const u = await user();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-01T10:00:00Z'));
      const bearer = await bearerFor(db, u.id);
      const lastUsed = async () => (await db.select().from(apiKeys))[0]?.lastUsedAt?.toISOString();
      expect(await lastUsed()).toBeUndefined();
      await call('GET', '/me', bearer);
      expect(await lastUsed()).toBe('2026-11-01T10:00:00.000Z');
      vi.setSystemTime(new Date('2026-11-01T10:00:59Z'));
      await call('GET', '/me', bearer);
      expect(await lastUsed()).toBe('2026-11-01T10:00:00.000Z');
      vi.setSystemTime(new Date(Date.parse('2026-11-01T10:00:00Z') + MINUTE + 1000));
      await call('GET', '/me', bearer);
      expect(await lastUsed()).toBe('2026-11-01T10:01:01.000Z');
    });

    it('shows in the list', async () => {
      const a = await signedIn();
      const bearer = await bearerFor(db, a.id);
      await call('GET', '/me', bearer);
      const items = (await call('GET', '/me/api-keys', a.headers)).json<{
        items: { lastUsedAt: string | null }[];
      }>().items;
      expect(items[0]?.lastUsedAt).not.toBeNull();
    });
  });

  describe('OpenAPI', () => {
    it('lists the three routes, with cookieAuth alone on the session-only ones and no signature', async () => {
      const response = await call('GET', '/openapi.json');
      const doc = response.json<{
        paths: Record<string, Record<string, { security?: unknown }>>;
        components: { schemas: Record<string, { properties: Record<string, unknown> }> };
      }>();
      expect(doc.paths['/me/api-keys']?.['get']?.security).toBeUndefined();
      expect(doc.paths['/me/api-keys']?.['post']?.security).toEqual([{ cookieAuth: [] }]);
      expect(doc.paths['/me/api-keys/{id}']?.['delete']?.security).toEqual([{ cookieAuth: [] }]);
      expect(Object.keys(doc.components.schemas['CreatedApiKey']?.properties ?? {})).toContain(
        'key',
      );
      expect(Object.keys(doc.components.schemas['ApiKey']?.properties ?? {})).not.toContain('key');
      expect(JSON.stringify(doc)).not.toMatch(/signature/i);
    });
  });
});
