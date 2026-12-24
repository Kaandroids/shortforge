import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { meSchema, userRefSchema } from '../../shared/accounts.js';
import { problem, problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Config, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { createTestUser, fakePasswords, ORIGIN } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAccounts, purgeExpiredSessions, resetPassword } from './index.js';
import { sessions } from './schema.js';
import type { Passwords } from './passwords.js';
import { sha256Hex } from './tokens.js';

// Distinctive values: none of them may appear in any log line.
const probePassword = 'probe-password-1c9e47a3';
const wrongPassword = 'probe-wrong-password-d51b20f8';

const DAY = 86_400_000;
const MINUTE = 60_000;

describe.skipIf(skipWithoutDatabase)('sessions, sign-in and sign-out against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let log: ReturnType<typeof captureLogger>;
  const passwords = fakePasswords();
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await testDb.drop();
  });
  beforeEach(async () => {
    log = captureLogger();
    setLogger(log.logger);
    await db.execute(sql`DELETE FROM users`);
  });
  afterEach(() => {
    vi.useRealTimers();
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain(wrongPassword);
    expect(text).not.toContain('$argon2id$');
  });

  async function appFor(
    options: { config?: Config; passwords?: Passwords } = {},
  ): Promise<FastifyInstance> {
    const config = options.config ?? testConfig();
    const accounts = createAccounts({ db, config, passwords: options.passwords ?? passwords });
    const { app } = await buildTestApp({
      config,
      authenticate: accounts.authenticate,
      features: [accounts.feature],
    });
    // The app logs through the shared logger of this test.
    await app.ready();
    apps.push(app);
    return app;
  }

  const user = () => createTestUser(db, { password: probePassword, passwords });

  function login(app: FastifyInstance, username: string, password: string, headers = {}) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/session',
      headers,
      payload: { username, password },
    });
  }

  function setCookie(response: { headers: Record<string, unknown> }): string {
    const header = response.headers['set-cookie'];
    expect(typeof header).toBe('string');
    return header as string;
  }

  function tokenOf(header: string): string {
    const match = /^[^=]+=([^;]*)/.exec(header);
    return match?.[1] ?? '';
  }

  async function sessionRows(): Promise<
    { token_hash: string; created_at: Date; last_seen_at: Date; expires_at: Date }[]
  > {
    const rows = await db.select().from(sessions).orderBy(sessions.createdAt);
    return rows.map((r) => ({
      token_hash: r.tokenHash,
      created_at: r.createdAt,
      last_seen_at: r.lastSeenAt,
      expires_at: r.expiresAt,
    }));
  }

  async function insertSession(
    userId: string,
    token: string,
    times: { created: number; seen: number; expires: number },
  ): Promise<void> {
    await db.execute(
      sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
          VALUES (${sha256Hex(token)}, ${userId}, ${new Date(times.created)}, ${new Date(times.seen)}, ${new Date(times.expires)})`,
    );
  }

  const get = (app: FastifyInstance, url: string, cookie?: string, headers = {}) =>
    app.inject({
      method: 'GET',
      url: `/api/v1${url}`,
      headers: { ...(cookie === undefined ? {} : { cookie }), ...headers },
    });

  describe('POST /session', () => {
    it('answers 201 {id, username} with the exact cookie for an http PUBLIC_URL', async () => {
      const app = await appFor();
      const u = await user();
      const response = await login(app, u.username, probePassword);
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ id: u.id, username: u.username });
      expect(userRefSchema.safeParse(response.json()).success).toBe(true);
      const header = setCookie(response);
      expect(header).toMatch(
        /^sf_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/,
      );
      expect(header).not.toMatch(/Secure|Domain/i);
    });

    it('uses __Host-sf_session with Secure for an https PUBLIC_URL', async () => {
      const app = await appFor({ config: testConfig({ PUBLIC_URL: 'https://short.example' }) });
      const u = await user();
      const response = await login(app, u.username, probePassword);
      expect(response.statusCode).toBe(201);
      const header = setCookie(response);
      expect(header).toMatch(
        /^__Host-sf_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
      );
      expect(header).not.toMatch(/Domain/i);
    });

    it('ignores X-Forwarded-Proto: an http URL still gives sf_session without Secure', async () => {
      const app = await appFor();
      const u = await user();
      const response = await login(app, u.username, probePassword, {
        'x-forwarded-proto': 'https',
      });
      const header = setCookie(response);
      expect(header.startsWith('sf_session=')).toBe(true);
      expect(header).not.toMatch(/Secure/);
    });

    it('never redirects a plain-HTTP request to HTTPS with an https PUBLIC_URL, signed out or signed in', async () => {
      const app = await appFor({ config: testConfig({ PUBLIC_URL: 'https://short.example' }) });
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const requests: [string, string | undefined, number][] = [
        ['/api/v1/me', undefined, 401],
        ['/api/v1/me', cookie, 200],
        ['/admin', undefined, 404],
        ['/admin', cookie, 404],
      ];
      for (const [url, withCookie, status] of requests) {
        for (const extra of [{}, { 'x-forwarded-proto': 'http' }]) {
          const response = await app.inject({
            method: 'GET',
            url,
            headers: { ...(withCookie === undefined ? {} : { cookie: withCookie }), ...extra },
          });
          expect(response.statusCode, `${url} ${withCookie === undefined ? 'out' : 'in'}`).toBe(
            status,
          );
          expect(response.headers['location']).toBeUndefined();
        }
      }
    });

    it('stores only the SHA-256 of the token, and no row holds the token itself', async () => {
      const app = await appFor();
      const u = await user();
      const response = await login(app, u.username, probePassword);
      const token = tokenOf(setCookie(response));
      const rows = await sessionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.token_hash).toBe(sha256Hex(token));
      expect(JSON.stringify(rows)).not.toContain(token);
      expect(JSON.stringify(log.lines)).not.toContain(token);
    });

    it('finds the user in any case of the username', async () => {
      const app = await appFor();
      const u = await createTestUser(db, { username: 'alice', password: probePassword, passwords });
      const response = await login(app, 'ALICE', probePassword);
      expect(response.statusCode).toBe(201);
      expect(response.json<{ id: string }>().id).toBe(u.id);
    });

    it('records last_login_at', async () => {
      const app = await appFor();
      const u = await user();
      await login(app, u.username, probePassword);
      const me = await get(
        app,
        '/me',
        tokenCookie(setCookieOf(await login(app, u.username, probePassword))),
      );
      expect(me.json<{ lastLoginAt: string | null }>().lastLoginAt).not.toBeNull();
    });

    it('answers the same 401 for a wrong password, an unknown name and an impossible name', async () => {
      const app = await appFor();
      const verifyDummy = vi.spyOn(passwords, 'verifyDummy');
      const u = await user();
      const wrong = await login(app, u.username, wrongPassword);
      expect(verifyDummy).not.toHaveBeenCalled();
      const unknown = await login(app, 'nobody-here', wrongPassword);
      expect(verifyDummy).toHaveBeenCalledTimes(1);
      const impossible = await login(app, 'bad name!', wrongPassword);
      expect(verifyDummy).toHaveBeenCalledTimes(2);
      verifyDummy.mockRestore();
      for (const response of [wrong, unknown, impossible]) {
        expect(response.statusCode).toBe(401);
        expect(response.headers['content-type']).toContain('application/problem+json');
        expect(response.headers['set-cookie']).toBeUndefined();
      }
      const normal = (r: typeof wrong) => {
        const body = r.json<Record<string, unknown>>();
        delete body['requestId'];
        return { body, www: r.headers['www-authenticate'] };
      };
      expect(normal(unknown)).toEqual(normal(wrong));
      expect(normal(impossible)).toEqual(normal(wrong));
      expect(normal(wrong).body['title']).toBe('Invalid username or password');
      expect(problemSchema.safeParse(wrong.json()).success).toBe(true);
      expect(await sessionRows()).toHaveLength(0);
    });

    it.each([
      ['an empty object', {}, 'body.username'],
      ['an empty username', { username: '', password: 'x' }, 'body.username'],
      ['an empty password', { username: 'alice', password: '' }, 'body.password'],
      ['a username array', { username: ['x'], password: 'x' }, 'body.username'],
      ['a numeric password', { username: 'alice', password: 12 }, 'body.password'],
      ['a 513-unit password', { username: 'alice', password: 'x'.repeat(513) }, 'body.password'],
      ['a 65-character username', { username: 'a'.repeat(65), password: 'x' }, 'body.username'],
    ])('answers 400 naming the field for %s', async (_name, payload, field) => {
      const app = await appFor();
      const response = await app.inject({ method: 'POST', url: '/api/v1/session', payload });
      expect(response.statusCode).toBe(400);
      const body = response.json<{ errors: { field: string }[] }>();
      expect(body.errors.map((e) => e.field)).toContain(field);
    });

    it('answers 415 for a body that is not JSON', async () => {
      const app = await appFor();
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/session',
        headers: { 'content-type': 'text/plain' },
        payload: 'username=a&password=b',
      });
      expect(response.statusCode).toBe(415);
    });

    it('refuses a foreign Origin with 403 and allows no Origin and the site Origin', async () => {
      const app = await appFor();
      const u = await user();
      const foreign = await login(app, u.username, probePassword, {
        origin: 'https://evil.example',
      });
      expect(foreign.statusCode).toBe(403);
      expect(foreign.json<{ title: string }>().title).toBe('Origin not allowed');
      expect(await sessionRows()).toHaveLength(0);
      expect((await login(app, u.username, probePassword)).statusCode).toBe(201);
      expect((await login(app, u.username, probePassword, { origin: ORIGIN })).statusCode).toBe(
        201,
      );
    });

    it('creates a new session and deletes the presented one', async () => {
      const app = await appFor();
      const u = await user();
      const first = await login(app, u.username, probePassword);
      const oldCookie = tokenCookie(setCookie(first));
      const second = await login(app, u.username, probePassword, { cookie: oldCookie });
      expect(second.statusCode).toBe(201);
      expect(await sessionRows()).toHaveLength(1);
      expect((await get(app, '/me', oldCookie)).statusCode).toBe(401);
      expect((await get(app, '/me', tokenCookie(setCookie(second)))).statusCode).toBe(200);
    });

    it('deletes the presented session whoever it belonged to', async () => {
      const app = await appFor();
      const a = await user();
      const b = await user();
      const ofA = await login(app, a.username, probePassword);
      await login(app, b.username, probePassword, { cookie: tokenCookie(setCookie(ofA)) });
      const owners = await db.execute<{ user_id: string }>(sql`SELECT user_id FROM sessions`);
      expect(owners.rows.map((r) => r.user_id)).toEqual([b.id]);
    });

    it('deletes the expired sessions of the user, and only theirs', async () => {
      const app = await appFor();
      const a = await user();
      const b = await user();
      const now = Date.now();
      await insertSession(a.id, 'a'.repeat(43), {
        created: now - 40 * DAY,
        seen: now - 40 * DAY,
        expires: now - 10 * DAY,
      });
      await insertSession(a.id, 'b'.repeat(43), {
        created: now - 95 * DAY,
        seen: now - DAY,
        expires: now + 10 * DAY,
      });
      await insertSession(a.id, 'c'.repeat(43), {
        created: now - DAY,
        seen: now - DAY,
        expires: now + 29 * DAY,
      });
      await insertSession(b.id, 'd'.repeat(43), {
        created: now - 40 * DAY,
        seen: now - 40 * DAY,
        expires: now - 10 * DAY,
      });
      await login(app, a.username, probePassword);
      const left = await db.execute<{ token_hash: string; user_id: string }>(
        sql`SELECT token_hash, user_id FROM sessions`,
      );
      expect(left.rows).toHaveLength(3);
      expect(left.rows.map((r) => r.token_hash)).toContain(sha256Hex('c'.repeat(43)));
      expect(left.rows.map((r) => r.token_hash)).toContain(sha256Hex('d'.repeat(43)));
    });

    it('rehashes a password hash made with other parameters, and never logs it', async () => {
      const old = fakePasswords();
      const u = await createTestUser(db, { password: probePassword, passwords: old });
      const stale: Passwords = {
        ...passwords,
        needsRehash: () => true,
        hash: () => Promise.resolve('$argon2id$rehashed-probe'),
      };
      const app = await appFor({ passwords: stale });
      expect((await login(app, u.username, probePassword)).statusCode).toBe(201);
      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE id = ${u.id}`,
      );
      expect(row.rows[0]?.password_hash).toBe('$argon2id$rehashed-probe');
    });

    it('skips the rehash, and still signs in, when the hashing queue is full', async () => {
      const u = await user();
      const [before] = (
        await db.execute<{ password_hash: string }>(
          sql`SELECT password_hash FROM users WHERE id = ${u.id}`,
        )
      ).rows;
      const busy: Passwords = {
        ...passwords,
        needsRehash: () => true,
        hash: () => Promise.reject(problem.unavailable('busy')),
      };
      const app = await appFor({ passwords: busy });
      const response = await login(app, u.username, probePassword);
      expect(response.statusCode).toBe(201);
      const [after] = (
        await db.execute<{ password_hash: string; last_login_at: string | null }>(
          sql`SELECT password_hash, last_login_at FROM users WHERE id = ${u.id}`,
        )
      ).rows;
      expect(after?.password_hash).toBe(before?.password_hash);
      expect(after?.last_login_at).not.toBeNull();
    });

    it('refuses the sign-in when the password was reset between the check and the transaction', async () => {
      const u = await user();
      const racing: Passwords = {
        ...passwords,
        verify: async (hash, password) => {
          const ok = await passwords.verify(hash, password);
          // The operator resets the password after the check and before BEGIN.
          await resetPassword(db, u.username, 'probe-reset-password-77aa', passwords);
          return ok;
        },
      };
      const app = await appFor({ passwords: racing });
      const response = await login(app, u.username, probePassword);
      expect(response.statusCode).toBe(401);
      expect(response.json<{ title: string }>().title).toBe('Invalid username or password');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await sessionRows()).toHaveLength(0);
    });

    it('refuses the sign-in of a user deleted between the check and the transaction', async () => {
      const u = await user();
      const racing: Passwords = {
        ...passwords,
        verify: async (hash, password) => {
          const ok = await passwords.verify(hash, password);
          await db.execute(sql`DELETE FROM users WHERE id = ${u.id}`);
          return ok;
        },
      };
      const app = await appFor({ passwords: racing });
      const response = await login(app, u.username, probePassword);
      expect(response.statusCode).toBe(401);
      expect(await sessionRows()).toHaveLength(0);
    });

    it('answers a 500 Problem with no Set-Cookie and no session when the session insert fails', async () => {
      const u = await user();
      const app = await appFor();
      await db.execute(sql`
        CREATE FUNCTION refuse_session_insert() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'session insert refused (probe)'; END $$`);
      await db.execute(
        sql`CREATE TRIGGER refuse_session_insert BEFORE INSERT ON sessions
            FOR EACH ROW EXECUTE FUNCTION refuse_session_insert()`,
      );
      try {
        const response = await login(app, u.username, probePassword);
        expect(response.statusCode).toBe(500);
        expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
        expect(response.json()).toMatchObject({
          type: 'urn:shortforge:problem:server-error',
          status: 500,
        });
        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.body).not.toContain('probe');
      } finally {
        await db.execute(sql`DROP TRIGGER refuse_session_insert ON sessions`);
        await db.execute(sql`DROP FUNCTION refuse_session_insert()`);
      }
      expect(await sessionRows()).toHaveLength(0);
    });

    it('computes the rehash before BEGIN', async () => {
      const u = await user();
      const events: string[] = [];
      const spy: Passwords = {
        ...passwords,
        needsRehash: () => true,
        hash: (p) => {
          events.push('hash');
          return passwords.hash(p);
        },
      };
      const app = await appFor({ passwords: spy });
      const original = db.transaction.bind(db);
      const transaction = vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
        events.push('begin');
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as typeof db.transaction);
      await login(app, u.username, probePassword);
      transaction.mockRestore();
      expect(events).toEqual(['hash', 'begin']);
    });

    it('signs in a second user like the first (all users are equal)', async () => {
      const app = await appFor();
      const a = await user();
      const b = await user();
      for (const who of [a, b]) {
        const response = await login(app, who.username, probePassword);
        expect(response.statusCode).toBe(201);
        const me = await get(app, '/me', tokenCookie(setCookie(response)));
        expect(me.json<{ username: string }>().username).toBe(who.username);
      }
    });

    it('works with the real Argon2id implementation', async () => {
      const real = createAccounts({ db, config: testConfig() });
      const { app } = await buildTestApp({
        authenticate: real.authenticate,
        features: [real.feature],
      });
      apps.push(app);
      const { createUser } = await import('./index.js');
      await createUser(db, { username: 'argon-user', password: probePassword }, { actor: null });
      expect((await login(app, 'argon-user', probePassword)).statusCode).toBe(201);
      expect((await login(app, 'argon-user', wrongPassword)).statusCode).toBe(401);
      expect((await login(app, 'argon-nobody', wrongPassword)).statusCode).toBe(401);
    });
  });

  describe('the session cookie', () => {
    it('slides only after 5 minutes: a younger last_seen_at writes nothing (fake clock)', async () => {
      const app = await appFor();
      const u = await user();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const [before] = await sessionRows();

      vi.setSystemTime(new Date('2026-03-01T12:04:59Z'));
      const young = await get(app, '/me', cookie);
      expect(young.statusCode).toBe(200);
      expect(young.headers['set-cookie']).toBeUndefined();
      expect(await sessionRows()).toEqual([before]);

      vi.setSystemTime(new Date('2026-03-01T12:05:01Z'));
      const due = await get(app, '/me', cookie);
      expect(due.statusCode).toBe(200);
      const [after] = await sessionRows();
      expect(after?.last_seen_at.toISOString()).toBe('2026-03-01T12:05:01.000Z');
      expect(after?.expires_at.toISOString()).toBe('2026-03-31T12:05:01.000Z');
      expect(after?.created_at).toEqual(before?.created_at);
      const header = setCookie(due);
      expect(header).toContain(cookie);
      expect(header).toContain('Max-Age=2592000');
      expect(header).toMatch(/HttpOnly/);
    });

    it('slides once when two requests find the session due at the same time', async () => {
      const app = await appFor();
      const u = await user();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      vi.setSystemTime(new Date('2026-03-01T12:10:00Z'));
      const [one, two] = await Promise.all([get(app, '/me', cookie), get(app, '/me', cookie)]);
      expect(one.statusCode).toBe(200);
      expect(two.statusCode).toBe(200);
      const sent = [one, two].filter((r) => r.headers['set-cookie'] !== undefined);
      expect(sent).toHaveLength(1);
    });

    it('never slides the expiry beyond 90 days after creation', async () => {
      const app = await appFor();
      const u = await user();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      // Used every few weeks, so that the session never expires by inactivity.
      for (const day of [25, 50, 75]) {
        vi.setSystemTime(new Date(Date.parse('2026-01-01T00:00:00Z') + day * DAY));
        expect((await get(app, '/me', cookie)).statusCode).toBe(200);
      }
      const [row] = await sessionRows();
      expect(row?.expires_at.getTime()).toBe(Date.parse('2026-01-01T00:00:00Z') + 90 * DAY);
      vi.setSystemTime(new Date(Date.parse('2026-01-01T00:00:00Z') + 76 * DAY));
      const header = setCookie(await get(app, '/me', cookie));
      expect(header).toMatch(/Max-Age=1209600;/);
    });

    it('refuses a session 90 days old with 401 and deletes it, even when used yesterday', async () => {
      const app = await appFor();
      const u = await user();
      const now = Date.now();
      const token = 'o'.repeat(43);
      await insertSession(u.id, token, {
        created: now - 91 * DAY,
        seen: now - DAY,
        expires: now + 20 * DAY,
      });
      const response = await get(app, '/me', `sf_session=${token}`);
      expect(response.statusCode).toBe(401);
      expect(await sessionRows()).toHaveLength(0);
    });

    it('answers 401 "Authentication required" for an expired session, deletes it and clears the cookie', async () => {
      const app = await appFor();
      const u = await user();
      const now = Date.now();
      const token = 'e'.repeat(43);
      await insertSession(u.id, token, {
        created: now - 40 * DAY,
        seen: now - 31 * DAY,
        expires: now - DAY,
      });
      const response = await get(app, '/me', `sf_session=${token}`);
      expect(response.statusCode).toBe(401);
      expect(response.json<{ title: string }>().title).toBe('Authentication required');
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(setCookie(response)).toMatch(
        /^sf_session=; Max-Age=0; Path=\/; Expires=.*; HttpOnly; SameSite=Lax$/,
      );
      expect(await sessionRows()).toHaveLength(0);
    });

    it('answers 401 and clears the cookie for an unknown token', async () => {
      const app = await appFor();
      const response = await get(app, '/me', `sf_session=${'u'.repeat(43)}`);
      expect(response.statusCode).toBe(401);
      expect(setCookie(response)).toContain('Max-Age=0');
    });

    it('answers 401 without a cookie, and for a malformed cookie, with no clearing cookie', async () => {
      const app = await appFor();
      for (const cookie of [undefined, 'sf_session=short', 'sf_session=']) {
        const response = await get(app, '/me', cookie);
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer');
        expect(response.headers['set-cookie']).toBeUndefined();
      }
    });

    it('reads only the configured name', async () => {
      const app = await appFor();
      const u = await user();
      const token = tokenOf(setCookie(await login(app, u.username, probePassword)));
      expect((await get(app, '/me', `__Host-sf_session=${token}`)).statusCode).toBe(401);
      expect((await get(app, '/me', `sf_session=${token}`)).statusCode).toBe(200);
    });

    it('lets the cookie decide when Authorization has another scheme, and refuses Bearer', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const basic = await get(app, '/me', cookie, { authorization: 'Basic dXNlcjpwdw==' });
      expect(basic.statusCode).toBe(200);
      const bearer = await get(app, '/me', cookie, { authorization: 'Bearer sf_nothing' });
      expect(bearer.statusCode).toBe(401);
    });

    it('makes one credential check per request', async () => {
      const config = testConfig();
      const accounts = createAccounts({ db, config, passwords });
      const authenticate = vi.fn(accounts.authenticate);
      const { app } = await buildTestApp({
        config,
        authenticate,
        features: [accounts.feature],
      });
      apps.push(app);
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      expect(authenticate).not.toHaveBeenCalled();
      await get(app, '/me', cookie);
      expect(authenticate).toHaveBeenCalledTimes(1);
    });
  });

  describe('DELETE /session', () => {
    const del = (app: FastifyInstance, cookie: string, headers: Record<string, string> = {}) =>
      app.inject({ method: 'DELETE', url: '/api/v1/session', headers: { cookie, ...headers } });

    it('answers 204, deletes the session, clears the cookie, and the old cookie then gives 401', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const response = await del(app, cookie, { origin: ORIGIN });
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(setCookie(response)).toMatch(
        /^sf_session=; Max-Age=0; Path=\/; Expires=.*; HttpOnly; SameSite=Lax$/,
      );
      expect(await sessionRows()).toHaveLength(0);
      const again = await del(app, cookie, { origin: ORIGIN });
      expect(again.statusCode).toBe(401);
      expect(setCookie(again)).toContain('Max-Age=0');
      expect((await get(app, '/me', cookie)).statusCode).toBe(401);
    });

    it.each([
      ['no Origin', {}],
      ['Origin: null', { origin: 'null' }],
    ])('refuses a valid session with %s with 403 and keeps the session', async (_name, headers) => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const response = await del(app, cookie, headers);
      expect(response.statusCode).toBe(403);
      expect(response.json<{ title: string }>().title).toBe('Origin not allowed');
      expect(await sessionRows()).toHaveLength(1);
      expect((await get(app, '/me', cookie)).statusCode).toBe(200);
    });

    it('deletes only the session of the cookie', async () => {
      const app = await appFor();
      const u = await user();
      const first = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const second = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      expect((await del(app, first, { origin: ORIGIN })).statusCode).toBe(204);
      expect((await get(app, '/me', second)).statusCode).toBe(200);
    });

    it('answers 401 with a clearing cookie when the session has expired (and deletes it)', async () => {
      const app = await appFor();
      const u = await user();
      const now = Date.now();
      await insertSession(u.id, 'x'.repeat(43), {
        created: now - 40 * DAY,
        seen: now - 31 * DAY,
        expires: now - DAY,
      });
      const response = await del(app, `sf_session=${'x'.repeat(43)}`, { origin: ORIGIN });
      expect(response.statusCode).toBe(401);
      expect(setCookie(response)).toContain('Max-Age=0');
      expect(await sessionRows()).toHaveLength(0);
    });

    it('answers 401 without a cookie, and 403 without the site Origin', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const none = await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { origin: ORIGIN },
      });
      expect(none.statusCode).toBe(401);
      expect((await del(app, cookie)).statusCode).toBe(403);
      expect((await del(app, cookie, { origin: 'https://evil.example' })).statusCode).toBe(403);
      expect(await sessionRows()).toHaveLength(1);
    });

    it('refuses a body', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { cookie, origin: ORIGIN },
        payload: { x: 1 },
      });
      expect(response.statusCode).toBe(400);
    });

    it('lets a second user sign out like the first', async () => {
      const app = await appFor();
      await user();
      const b = await user();
      const cookie = tokenCookie(setCookie(await login(app, b.username, probePassword)));
      expect((await del(app, cookie, { origin: ORIGIN })).statusCode).toBe(204);
    });
  });

  describe('GET /me', () => {
    it('answers {id, username, createdAt, lastLoginAt} with ISO strings', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const response = await get(app, '/me', cookie);
      expect(response.statusCode).toBe(200);
      const body = response.json<{
        id: string;
        username: string;
        createdAt: string;
        lastLoginAt: string;
      }>();
      expect(meSchema.safeParse(body).success).toBe(true);
      expect(body.id).toBe(u.id);
      expect(body.username).toBe(u.username);
      expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
      expect(new Date(body.lastLoginAt).toISOString()).toBe(body.lastLoginAt);
      expect(JSON.stringify(body)).not.toMatch(/hash|password/i);
    });

    it('has lastLoginAt null for a user who never signed in (read from the row)', async () => {
      const app = await appFor();
      const u = await user();
      const token = 'n'.repeat(43);
      const now = Date.now();
      await insertSession(u.id, token, { created: now, seen: now, expires: now + DAY });
      const body = (await get(app, '/me', `sf_session=${token}`)).json<{
        lastLoginAt: string | null;
      }>();
      expect(body.lastLoginAt).toBeNull();
    });

    it('is a read: it needs no Origin and changes nothing before the 5 minutes pass', async () => {
      const app = await appFor();
      const u = await user();
      const cookie = tokenCookie(setCookie(await login(app, u.username, probePassword)));
      const [before] = await sessionRows();
      expect((await get(app, '/me', cookie)).statusCode).toBe(200);
      expect(await sessionRows()).toEqual([before]);
    });
  });

  describe('purgeExpiredSessions', () => {
    it('deletes every expired session and every one past its maximum age, and no other', async () => {
      const u = await user();
      const now = Date.now();
      await insertSession(u.id, '1'.repeat(43), {
        created: now - 40 * DAY,
        seen: now - 31 * DAY,
        expires: now - DAY,
      });
      await insertSession(u.id, '2'.repeat(43), {
        created: now - 91 * DAY,
        seen: now - DAY,
        expires: now + 20 * DAY,
      });
      await insertSession(u.id, '3'.repeat(43), {
        created: now - 10 * DAY,
        seen: now - MINUTE,
        expires: now + 20 * DAY,
      });
      await insertSession(u.id, '4'.repeat(43), {
        created: now - 89 * DAY,
        seen: now - MINUTE,
        expires: now + MINUTE,
      });
      expect(await purgeExpiredSessions(db)).toBe(2);
      const rows = await sessionRows();
      expect(rows.map((r) => r.token_hash).sort()).toEqual(
        [sha256Hex('3'.repeat(43)), sha256Hex('4'.repeat(43))].sort(),
      );
      expect(await purgeExpiredSessions(db)).toBe(0);
    });
  });

  describe('audit events', () => {
    it('logs auth.login, auth.login_failed (no actor, no username) and auth.logout', async () => {
      const app = await appFor();
      const u = await user();
      await login(app, 'ghost-user-probe', wrongPassword);
      await login(app, u.username, wrongPassword);
      const ok = await login(app, u.username, probePassword);
      await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { cookie: tokenCookie(setCookie(ok)), origin: ORIGIN },
      });
      const events = log.lines.filter(
        (l) => typeof l['event'] === 'string' && String(l['event']).startsWith('auth.'),
      );
      expect(events.map((e) => e['event'])).toEqual([
        'auth.login_failed',
        'auth.login_failed',
        'auth.login',
        'auth.logout',
      ]);
      for (const failed of events.slice(0, 2)) {
        expect(failed['level']).toBe(30);
        expect(Object.keys(failed)).not.toContain('actorId');
        expect(Object.keys(failed)).not.toContain('actorUsername');
        expect(typeof failed['requestId']).toBe('string');
      }
      for (const done of events.slice(2)) {
        expect(done['actorId']).toBe(u.id);
        expect(done['actorUsername']).toBe(u.username);
      }
      const text = JSON.stringify(log.lines);
      expect(text).not.toContain('ghost-user-probe');
      expect(text).not.toContain(tokenOf(setCookie(ok)));
    });
  });

  describe('the API document', () => {
    it('lists the three routes, the sign-in as public and the sign-out as session only', async () => {
      const app = await appFor();
      const document = (await get(app, '/openapi.json')).json<{
        paths: Record<string, Record<string, { security?: unknown }>>;
      }>();
      expect(document.paths['/session']?.['post']?.security).toEqual([]);
      expect(document.paths['/session']?.['delete']?.security).toEqual([{ cookieAuth: [] }]);
      expect(document.paths['/me']?.['get']).toBeDefined();
    });
  });
});

/** `Cookie` header value of a `Set-Cookie` header. */
function tokenCookie(header: string): string {
  const match = /^([^=]+=[^;]*)/.exec(header);
  return match?.[1] ?? '';
}

function setCookieOf(response: { headers: Record<string, unknown> }): string {
  return response.headers['set-cookie'] as string;
}
