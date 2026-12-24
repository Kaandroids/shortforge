import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problem, problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { createTestUser, fakePasswords, ORIGIN, signIn } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAccounts, createApiKey } from './index.js';
import type { Passwords } from './passwords.js';
import { apiKeys, sessions, users } from './schema.js';
import { sha256Hex } from './tokens.js';

// Distinctive values: none of them may appear in any log line.
const probePassword = 'probe-password-5d93a1e7';
const probeNew = 'probe-new-password-c4182be0';
const wrongPassword = 'probe-wrong-password-91f0d3a8';

const SESSION_ONLY_DETAIL = 'This action needs a signed-in session; an API key cannot do it';

describe.skipIf(skipWithoutDatabase)('PATCH /me/password against PostgreSQL', () => {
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
    for (const secret of [probePassword, probeNew, wrongPassword]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/sf_[A-Za-z0-9_-]{43}/);
    expect(text).not.toContain('$argon2id$');
  });

  async function signedIn() {
    const u = await createTestUser(db, { password: probePassword, passwords });
    const cookie = await signIn(app, u.username, probePassword);
    return { ...u, cookie, headers: { cookie, origin: ORIGIN } };
  }

  const change = (
    headers: Record<string, string>,
    body: Record<string, unknown> = {},
    remoteAddress?: string,
  ) =>
    app.inject({
      method: 'PATCH',
      url: '/api/v1/me/password',
      headers,
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
      payload: { currentPassword: probePassword, newPassword: probeNew, ...body },
    });

  const me = (headers: Record<string, string>) =>
    app.inject({ method: 'GET', url: '/api/v1/me', headers });

  /** `Cookie` header value of the `Set-Cookie` of an answer. */
  function cookieOf(response: { headers: Record<string, unknown> }): string {
    const header = response.headers['set-cookie'];
    const match = typeof header === 'string' ? /^([^=]+=[^;]*)/.exec(header) : null;
    if (match?.[1] === undefined) throw new Error('no cookie was set');
    return match[1];
  }

  it('answers 204, keeps the caller signed in with a new cookie, and changes the password', async () => {
    const u = await signedIn();
    const response = await change(u.headers);
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    const header = String(response.headers['set-cookie']);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\//);
    const fresh = cookieOf(response);
    expect(fresh).not.toBe(u.cookie);
    // The old cookie is refused, the new one works.
    expect((await me({ cookie: u.cookie })).statusCode).toBe(401);
    expect((await me({ cookie: fresh })).statusCode).toBe(200);
    // The new password signs in; the old one does not.
    const old = await app.inject({
      method: 'POST',
      url: '/api/v1/session',
      payload: { username: u.username, password: probePassword },
      remoteAddress: '198.51.100.1',
    });
    expect(old.statusCode).toBe(401);
    await signIn(app, u.username, probeNew);
  });

  it('keeps created_at and stores only the hash of the new token', async () => {
    const u = await signedIn();
    const [before] = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    const response = await change(u.headers);
    const [after] = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    expect(after?.id).toBe(before?.id);
    expect(after?.createdAt.getTime()).toBe(before?.createdAt.getTime());
    expect(after?.tokenHash).not.toBe(before?.tokenHash);
    expect(after?.tokenHash).toBe(sha256Hex(cookieOf(response).split('=')[1] ?? ''));
  });

  it('deletes every other session of the user and leaves other users alone', async () => {
    const u = await signedIn();
    const second = await signIn(app, u.username, probePassword);
    const third = await signIn(app, u.username, probePassword);
    const other = await createTestUser(db, { password: probePassword, passwords });
    const otherCookie = await signIn(app, other.username, probePassword);
    const response = await change(u.headers);
    expect(response.statusCode).toBe(204);
    expect((await me({ cookie: second })).statusCode).toBe(401);
    expect((await me({ cookie: third })).statusCode).toBe(401);
    expect((await me({ cookie: cookieOf(response) })).statusCode).toBe(200);
    expect((await me({ cookie: otherCookie })).statusCode).toBe(200);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    expect(rows).toHaveLength(1);
  });

  it('keeps the API keys by default and revokes them all with revokeApiKeys: true', async () => {
    const u = await signedIn();
    const kept = await createApiKey(db, { userId: u.id, name: 'a' }, { actor: null });
    const bearer = { authorization: `Bearer ${kept.key}` };
    expect((await change(u.headers)).statusCode).toBe(204);
    expect((await me(bearer)).statusCode).toBe(200);

    const again = await signIn(app, u.username, probeNew);
    const response = await change(
      { cookie: again, origin: ORIGIN },
      { currentPassword: probeNew, newPassword: probePassword, revokeApiKeys: true },
    );
    expect(response.statusCode).toBe(204);
    expect((await me(bearer)).statusCode).toBe(401);
    const rows = await db.select().from(apiKeys).where(eq(apiKeys.userId, u.id));
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it("does not revoke another user's keys", async () => {
    const u = await signedIn();
    const other = await createTestUser(db, { password: probePassword, passwords });
    const key = await createApiKey(db, { userId: other.id, name: 'x' }, { actor: null });
    await change(u.headers, { revokeApiKeys: true });
    expect((await me({ authorization: `Bearer ${key.key}` })).statusCode).toBe(200);
  });

  it('answers a wrong currentPassword 400 on body.currentPassword and changes nothing', async () => {
    const u = await signedIn();
    const response = await change(u.headers, { currentPassword: wrongPassword });
    expect(response.statusCode).toBe(400);
    const body = problemSchema.parse(response.json());
    expect((body.errors ?? []).map((e) => e.field)).toEqual(['body.currentPassword']);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect((await me({ cookie: u.cookie })).statusCode).toBe(200);
    await signIn(app, u.username, probePassword);
  });

  it('refuses a new password of 11 or 129 characters on body.newPassword, and takes 12 and 128', async () => {
    const u = await signedIn();
    for (const newPassword of ['a'.repeat(11), 'a'.repeat(129)]) {
      const response = await change(u.headers, { newPassword });
      expect(response.statusCode).toBe(400);
      expect((problemSchema.parse(response.json()).errors ?? []).map((e) => e.field)).toEqual([
        'body.newPassword',
      ]);
    }
    const first = await change(u.headers, { newPassword: 'a'.repeat(12) });
    expect(first.statusCode).toBe(204);
    const second = await change(
      { cookie: cookieOf(first), origin: ORIGIN },
      { currentPassword: 'a'.repeat(12), newPassword: 'b'.repeat(128) },
    );
    expect(second.statusCode).toBe(204);
  });

  it('refuses unknown fields, a missing field and a non-boolean revokeApiKeys with 400', async () => {
    const u = await signedIn();
    expect((await change(u.headers, { extra: 1 })).statusCode).toBe(400);
    expect((await change(u.headers, { revokeApiKeys: 'yes' })).statusCode).toBe(400);
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/v1/me/password',
      headers: u.headers,
      payload: { newPassword: probeNew },
    });
    expect(missing.statusCode).toBe(400);
  });

  describe('the username counter', () => {
    it('counts a wrong password and answers the 11th wrong one 429 without verifying it', async () => {
      const verify = vi.fn((hash: string, password: string) =>
        Promise.resolve(hash === `$argon2id$fake$${password}`),
      );
      app = await buildApp({ ...passwords, verify });
      const u = await signedIn();
      verify.mockClear();
      // The correct sign-in gave its attempt back; ten wrong ones fill the ten.
      for (let i = 0; i < 10; i++) {
        expect((await change(u.headers, { currentPassword: wrongPassword })).statusCode).toBe(400);
      }
      const limited = await change(u.headers, { currentPassword: wrongPassword });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
      expect(verify).toHaveBeenCalledTimes(10);
      // Even the right password is refused from the address that sent the wrong ones.
      expect((await change(u.headers)).statusCode).toBe(429);
      expect(verify).toHaveBeenCalledTimes(10);
      // The session and the password are untouched.
      expect((await me({ cookie: u.cookie })).statusCode).toBe(200);
    });

    it('is shared with sign-in', async () => {
      const u = await signedIn();
      for (let i = 0; i < 8; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          payload: { username: u.username, password: wrongPassword },
          remoteAddress: `198.51.100.${i + 1}`,
        });
        expect(r.statusCode).toBe(401);
      }
      // Eight wrong sign-ins and two wrong current passwords fill the ten.
      expect((await change(u.headers, { currentPassword: wrongPassword })).statusCode).toBe(400);
      expect((await change(u.headers, { currentPassword: wrongPassword })).statusCode).toBe(400);
      expect((await change(u.headers, { currentPassword: wrongPassword })).statusCode).toBe(429);
    });

    it('lets the right current password through from an address without failures while sign-in failures fill the counter', async () => {
      const u = await signedIn();
      for (let i = 0; i < 10; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          payload: { username: u.username, password: wrongPassword },
          remoteAddress: `198.51.100.${i + 1}`,
        });
        expect(r.statusCode).toBe(401);
      }
      expect((await change(u.headers, {}, '203.0.113.20')).statusCode).toBe(204);
    });

    it('gives a correct password back: many changes in a row never use up the budget', async () => {
      const u = await signedIn();
      let cookie = u.cookie;
      let current = probePassword;
      for (let i = 0; i < 14; i++) {
        const next = `${probeNew}-${i}`;
        const response = await change(
          { cookie, origin: ORIGIN },
          { currentPassword: current, newPassword: next },
        );
        expect(response.statusCode).toBe(204);
        cookie = cookieOf(response);
        current = next;
      }
    });

    it('counts per user', async () => {
      const a = await signedIn();
      for (let i = 0; i < 10; i++) await change(a.headers, { currentPassword: wrongPassword });
      expect((await change(a.headers, { currentPassword: wrongPassword })).statusCode).toBe(429);
      const b = await signedIn();
      expect((await change(b.headers)).statusCode).toBe(204);
    });

    it('gives the attempt back when the hashing queue is full (503)', async () => {
      let full = false;
      app = await buildApp({
        ...passwords,
        verify: (hash, password) =>
          full ? Promise.reject(problem.unavailable()) : passwords.verify(hash, password),
      });
      const u = await signedIn();
      full = true;
      for (let i = 0; i < 15; i++) expect((await change(u.headers)).statusCode).toBe(503);
      full = false;
      expect((await change(u.headers)).statusCode).toBe(204);
    });
  });

  describe('the hash is computed before the transaction', () => {
    it('hashes the new password while no transaction is open', async () => {
      const u = await signedIn();
      let openTransactions = -1;
      app = await buildApp({
        ...passwords,
        hash: async (password) => {
          const result = await testDb.database.pool.query<{ n: string }>(
            `SELECT count(*) AS n FROM pg_stat_activity
             WHERE datname = current_database() AND state = 'idle in transaction'`,
          );
          openTransactions = Number(result.rows[0]?.n);
          return passwords.hash(password);
        },
      });
      const cookie = await signIn(app, u.username, probePassword);
      expect((await change({ cookie, origin: ORIGIN })).statusCode).toBe(204);
      expect(openTransactions).toBe(0);
    });
  });

  describe('the session-only rules', () => {
    it('refuses a valid key with 403 and the fixed detail, before validation', async () => {
      const u = await signedIn();
      const key = await createApiKey(db, { userId: u.id, name: 'k' }, { actor: null });
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/password',
        headers: { authorization: `Bearer ${key.key}` },
        payload: { bad: 1 },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json<{ detail: string }>().detail).toBe(SESSION_ONLY_DETAIL);
      const [row] = await db.select().from(users).where(eq(users.id, u.id));
      expect(row?.passwordHash).toBe(`$argon2id$fake$${probePassword}`);
    });

    it('answers 401 without a credential and 403 for a foreign or missing Origin', async () => {
      const u = await signedIn();
      const anonymous = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/password',
        payload: { currentPassword: probePassword, newPassword: probeNew },
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await change({ cookie: u.cookie })).statusCode).toBe(403);
      expect((await change({ cookie: u.cookie, origin: 'https://evil.example' })).statusCode).toBe(
        403,
      );
      expect((await me({ cookie: u.cookie })).statusCode).toBe(200);
    });
  });

  it('lets only one of two parallel requests of one session change the password', async () => {
    const u = await signedIn();
    const responses = await Promise.all([
      change(u.headers, { newPassword: `${probeNew}-one` }),
      change(u.headers, { newPassword: `${probeNew}-two` }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([204, 401]);
    const winner = responses.find((r) => r.statusCode === 204);
    if (winner === undefined) throw new Error('no request succeeded');
    // The late request rolled back: one password, one session, the winner's cookie works.
    expect((await me({ cookie: cookieOf(winner) })).statusCode).toBe(200);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    expect(rows).toHaveLength(1);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect([`${probeNew}-one`, `${probeNew}-two`].map((p) => `$argon2id$fake$${p}`)).toContain(
      row?.passwordHash,
    );
  });

  it('answers 401 and changes nothing when the password was reset after it was checked', async () => {
    let reset: (() => Promise<void>) | undefined;
    app = await buildApp({
      ...passwords,
      verify: async (hash, password) => {
        const ok = await passwords.verify(hash, password);
        await reset?.();
        return ok;
      },
    });
    const u = await signedIn();
    reset = async () => {
      reset = undefined;
      await db
        .update(users)
        .set({ passwordHash: '$argon2id$fake$reset-by-someone-else' })
        .where(eq(users.id, u.id));
    };
    const response = await change(u.headers);
    expect(response.statusCode).toBe(401);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row?.passwordHash).toBe('$argon2id$fake$reset-by-someone-else');
    expect((await me({ cookie: u.cookie })).statusCode).toBe(200);
  });

  it('answers 401 and changes nothing more when a winning change lands before the check', async () => {
    let winner: (() => Promise<void>) | undefined;
    app = await buildApp({
      ...passwords,
      verify: async (hash, password) => {
        const ran = winner !== undefined;
        await winner?.();
        // After the winner the stored hash is the new one, so the old password no longer matches.
        return passwords.verify(ran ? '$argon2id$fake$winner-password' : hash, password);
      },
    });
    const u = await signedIn();
    winner = async () => {
      winner = undefined;
      await db
        .update(users)
        .set({ passwordHash: '$argon2id$fake$winner-password' })
        .where(eq(users.id, u.id));
      await db
        .update(sessions)
        .set({ tokenHash: sha256Hex('token-of-the-winner') })
        .where(eq(sessions.userId, u.id));
    };
    const response = await change(u.headers);
    expect(response.statusCode).toBe(401);
    expect(response.headers['set-cookie']).toBeUndefined();
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row?.passwordHash).toBe('$argon2id$fake$winner-password');
    const rows = await db.select().from(sessions).where(eq(sessions.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(sha256Hex('token-of-the-winner'));
  });

  describe('the answers are the contract of the route', () => {
    const PROBLEM = 'application/problem+json';
    function expectProblem(response: Awaited<ReturnType<typeof change>>, status: number) {
      expect(response.statusCode).toBe(status);
      expect(String(response.headers['content-type'])).toContain(PROBLEM);
      return problemSchema.parse(response.json());
    }

    it('answers 400 for each field with a Problem naming it', async () => {
      const u = await signedIn();
      const wrong = expectProblem(await change(u.headers, { currentPassword: wrongPassword }), 400);
      expect((wrong.errors ?? []).map((e) => e.field)).toEqual(['body.currentPassword']);
      const short = expectProblem(await change(u.headers, { newPassword: 'short' }), 400);
      expect((short.errors ?? []).map((e) => e.field)).toEqual(['body.newPassword']);
    });

    it('answers 401, 403 for a key and for the Origin, and 429 as Problem Details', async () => {
      const u = await signedIn();
      const anonymous = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/password',
        payload: { currentPassword: probePassword, newPassword: probeNew },
      });
      expect(anonymous.statusCode).toBe(401);
      expect(String(anonymous.headers['content-type'])).toContain(PROBLEM);
      problemSchema.parse(anonymous.json());

      const key = await createApiKey(db, { userId: u.id, name: 'k' }, { actor: null });
      expectProblem(await change({ authorization: `Bearer ${key.key}` }), 403);
      expectProblem(await change({ cookie: u.cookie }), 403);
      expectProblem(await change({ cookie: u.cookie, origin: 'https://evil.example' }), 403);

      for (let i = 0; i < 10; i++) await change(u.headers, { currentPassword: wrongPassword });
      const limited = expectProblem(await change(u.headers), 429);
      expect(limited.retryAfter).toBeGreaterThan(0);
    });

    it('answers 204 with no content type and an empty body', async () => {
      const u = await signedIn();
      const response = await change(u.headers);
      expect(response.statusCode).toBe(204);
      expect(response.headers['content-type']).toBeUndefined();
      expect(response.body).toBe('');
    });
  });

  it('logs user.password_changed with the actor, the request id and the key count, and no secret', async () => {
    const u = await signedIn();
    await createApiKey(db, { userId: u.id, name: 'a' }, { actor: null });
    await createApiKey(db, { userId: u.id, name: 'b' }, { actor: null });
    const response = await change(u.headers, { revokeApiKeys: true });
    const line = log.lines.find((l) => l['event'] === 'user.password_changed');
    expect(line).toBeDefined();
    expect(line).toMatchObject({
      actorId: u.id,
      actorUsername: u.username,
      count: 2,
      requestId: response.headers['x-request-id'],
    });
    expect(JSON.stringify(line)).not.toContain(probeNew);
  });

  describe('OpenAPI', () => {
    it('lists the route as session only, with its body and the 204', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      const doc = response.json<{
        paths: Record<
          string,
          Record<
            string,
            {
              security?: unknown;
              responses: Record<string, unknown>;
              requestBody?: { content: Record<string, { schema: unknown }> };
            }
          >
        >;
      }>();
      const operation = doc.paths['/me/password']?.['patch'];
      expect(operation?.security).toEqual([{ cookieAuth: [] }]);
      expect(Object.keys(operation?.responses ?? {})).toContain('204');
      const schema = JSON.stringify(operation?.requestBody?.content['application/json']?.schema);
      expect(schema).toContain('currentPassword');
      expect(schema).toContain('newPassword');
      expect(schema).toContain('revokeApiKeys');
    });
  });
});
