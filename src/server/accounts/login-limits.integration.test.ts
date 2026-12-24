import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problem, ProblemError, problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Config, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAttemptLimit } from '../api/index.js';
import { createAccounts } from './index.js';
import {
  createPasswordAttempts,
  LOGIN_FAILED_NETWORKS,
  LOGIN_OVERFLOW_PER_USERNAME,
  LOGIN_USERNAME_LIMIT,
  loginUsernameKey,
} from './limits.js';
import { createHashingGate } from './hashing-gate.js';
import type { Passwords } from './passwords.js';

const MINUTE = 60_000;
const password = 'probe-password-77c1e0aa';
const wrong = 'probe-wrong-password-3b9f12d4';

describe('loginUsernameKey', () => {
  it('is the lower-case form of a name that fits the rule', () => {
    expect(loginUsernameKey('Alice')).toBe('alice');
    expect(loginUsernameKey('ALICE')).toBe('alice');
  });

  it('is undefined for a name that cannot exist', () => {
    expect(loginUsernameKey('bad name')).toBeUndefined();
    expect(loginUsernameKey('ab')).toBeUndefined();
    expect(loginUsernameKey('a'.repeat(65))).toBeUndefined();
    expect(loginUsernameKey('')).toBeUndefined();
  });

  it('allows 10 attempts per 15 minutes and keeps 50,000 entries', () => {
    expect(LOGIN_USERNAME_LIMIT).toEqual({ max: 10, timeWindowMs: 15 * MINUTE, size: 50_000 });
  });

  it('remembers the networks with wrong passwords for 15 minutes in 50,000 entries', () => {
    expect(LOGIN_FAILED_NETWORKS).toMatchObject({ timeWindowMs: 15 * MINUTE, size: 50_000 });
  });

  it('verifies at most 10 attempts per username past a full counter in 15 minutes', () => {
    expect(LOGIN_OVERFLOW_PER_USERNAME).toEqual({
      max: 10,
      timeWindowMs: 15 * MINUTE,
      size: 50_000,
    });
  });
});

describe('createPasswordAttempts', () => {
  const limited = (fn: () => unknown): number | undefined => {
    try {
      fn();
    } catch (err) {
      return err instanceof ProblemError && err.slug === 'rate-limited' ? err.status : -1;
    }
    return undefined;
  };

  it('uses up the username budget with wrong passwords only', () => {
    const attempts = createPasswordAttempts();
    for (let i = 0; i < 20; i += 1) attempts.begin('alice', `a${i}`).correct();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', `b${i}`).wrong();
    expect(limited(() => attempts.begin('alice', 'b0'))).toBe(429);
  });

  it('lets an address without failures past a full counter, and refuses one with failures', () => {
    const attempts = createPasswordAttempts();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', 'a').wrong();
    expect(limited(() => attempts.begin('alice', 'a'))).toBe(429);
    const fresh = attempts.begin('alice', 'b');
    // While B's attempt is being checked, a parallel one from B is refused.
    expect(limited(() => attempts.begin('alice', 'b'))).toBe(429);
    fresh.correct();
    // A right password left B unmarked; a wrong one over the counter throws the 429.
    expect(limited(() => attempts.begin('alice', 'b').wrong())).toBe(429);
    expect(limited(() => attempts.begin('alice', 'b'))).toBe(429);
  });

  it('gives everything back when the check is abandoned', () => {
    const attempts = createPasswordAttempts();
    for (let i = 0; i < 20; i += 1) attempts.begin('alice', 'a').abandoned();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', `b${i}`).wrong();
    // Address `a` never failed, so it may still try past the full counter.
    expect(limited(() => attempts.begin('alice', 'a'))).toBeUndefined();
  });

  it('verifies at most 10 attempts past a full counter, then refuses every network', () => {
    const attempts = createPasswordAttempts();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', 'a').wrong();
    let verified = 0;
    for (let i = 0; i < 50; i += 1) {
      const outcome = limited(() => {
        const attempt = attempts.begin('alice', `n${i}`);
        verified += 1;
        attempt.wrong();
      });
      expect(outcome).toBe(429);
    }
    expect(verified).toBe(10);
  });

  it('gives the overflow attempt back for a correct password', () => {
    const attempts = createPasswordAttempts();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', 'a').wrong();
    for (let i = 0; i < 30; i += 1) attempts.begin('alice', `owner${i}`).correct();
    // Thirty correct passwords left the whole overflow budget: ten more verifications.
    for (let i = 0; i < 10; i += 1) {
      expect(limited(() => attempts.begin('alice', `n${i}`))).toBeUndefined();
    }
    expect(limited(() => attempts.begin('alice', 'fresh'))).toBe(429);
  });

  it('gives back only in the window the attempt was counted in', () => {
    let time = 1_000_000;
    const now = (): number => time;
    const attempts = createPasswordAttempts({
      usernames: createAttemptLimit({ ...LOGIN_USERNAME_LIMIT, now }),
      overflow: createAttemptLimit({ ...LOGIN_OVERFLOW_PER_USERNAME, now }),
      failedNetworks: createAttemptLimit({ ...LOGIN_FAILED_NETWORKS, now }),
    });
    // Begun in one window and settled in the next, after ten wrong passwords filled it.
    const late = attempts.begin('alice', 'a');
    time += 15 * MINUTE;
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', `b${i}`).wrong();
    late.correct();
    // The give-back did not touch the new window: its counter is still full.
    expect(limited(() => attempts.begin('alice', 'b0'))).toBe(429);
  });

  it('answers a wrong password past a full counter with the seconds left at that moment', () => {
    let time = 1_000_000;
    const now = (): number => time;
    const attempts = createPasswordAttempts({
      usernames: createAttemptLimit({ ...LOGIN_USERNAME_LIMIT, now }),
      overflow: createAttemptLimit({ ...LOGIN_OVERFLOW_PER_USERNAME, now }),
      failedNetworks: createAttemptLimit({ ...LOGIN_FAILED_NETWORKS, now }),
    });
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', 'a').wrong();
    const slow = attempts.begin('alice', 'b');
    time += 5 * MINUTE;
    const retryAfter = (fn: () => unknown): number | undefined => {
      try {
        fn();
      } catch (err) {
        return err instanceof ProblemError ? err.retryAfter : undefined;
      }
      return undefined;
    };
    const fresh = retryAfter(() => attempts.begin('alice', 'a'));
    expect(fresh).toBe(10 * 60);
    expect(
      retryAfter(() => {
        slow.wrong();
      }),
    ).toBe(fresh);
  });

  it('marks the address for a name without a counter', () => {
    const attempts = createPasswordAttempts();
    attempts.begin(undefined, 'a').wrong();
    for (let i = 0; i < 10; i += 1) attempts.begin('alice', `b${i}`).wrong();
    expect(limited(() => attempts.begin('alice', 'a'))).toBe(429);
  });
});

describe.skipIf(skipWithoutDatabase)('login rate limits against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let log: ReturnType<typeof captureLogger>;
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
    expect(text).not.toContain(password);
    expect(text).not.toContain(wrong);
    // Counters hold names, but nothing writes them to the log.
    // Only the audit line of the test's own `createUser` carries a name.
    const limited = JSON.stringify(log.lines.filter((line) => line['event'] !== 'user.created'));
    expect(limited.toLowerCase()).not.toContain('ghost');
    expect(limited.toLowerCase()).not.toContain('alice');
  });

  async function appFor(
    options: { config?: Config; passwords?: Passwords } = {},
  ): Promise<FastifyInstance> {
    // With TRUST_PROXY=none every request counts by its socket address (`remoteAddress`).
    const config = options.config ?? testConfig({ TRUST_PROXY: 'none' });
    const accounts = createAccounts({
      db,
      config,
      passwords: options.passwords ?? fakePasswords(),
    });
    const { app } = await buildTestApp({
      config,
      authenticate: accounts.authenticate,
      features: [accounts.feature],
    });
    await app.ready();
    apps.push(app);
    return app;
  }

  function login(
    app: FastifyInstance,
    username: unknown,
    pass: unknown,
    remoteAddress = '198.51.100.1',
    headers: Record<string, string> = {},
  ) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/session',
      remoteAddress,
      headers,
      payload: { username, password: pass },
    });
  }

  const status = async (promise: ReturnType<typeof login>): Promise<number> =>
    (await promise).statusCode;

  function expectLimited(response: Awaited<ReturnType<typeof login>>) {
    expect(response.statusCode).toBe(429);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    const body = problemSchema.parse(response.json());
    expect(body.title).toBe('Too many requests');
    const header = response.headers['retry-after'];
    expect(Number(header)).toBeGreaterThanOrEqual(1);
    expect(Number(header)).toBeLessThanOrEqual(900);
    expect(body.retryAfter).toBe(Number(header));
    return response;
  }

  describe('per address', () => {
    it('answers the 11th attempt in 15 minutes 429, whatever the usernames', async () => {
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, `nobody-${i}`, wrong))).toBe(401);
      }
      expectLimited(await login(app, 'nobody-10', wrong));
      // Another address is not affected.
      expect(await status(login(app, 'nobody-11', wrong, '198.51.100.2'))).toBe(401);
    });

    it('counts a body that fails the schema, but not a refused content type', async () => {
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, ['x'], wrong))).toBe(400);
      }
      expect(await status(login(app, 'nobody', wrong))).toBe(429);

      const other = '198.51.100.9';
      for (let i = 0; i < 12; i += 1) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          remoteAddress: other,
          headers: { 'content-type': 'text/plain' },
          payload: 'x',
        });
        expect(response.statusCode).toBe(415);
      }
      expect(await status(login(app, 'nobody', wrong, other))).toBe(401);
    });

    it('does not move the counter with a forged X-Forwarded-For when the proxy is not trusted', async () => {
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) {
        const forged = { 'x-forwarded-for': `203.0.113.${i + 1}` };
        expect(await status(login(app, `nobody-${i}`, wrong, '198.51.100.1', forged))).toBe(401);
      }
      expectLimited(
        await login(app, 'nobody-x', wrong, '198.51.100.1', { 'x-forwarded-for': '203.0.113.99' }),
      );
    });

    it('believes X-Forwarded-For from a trusted proxy', async () => {
      const app = await appFor({ config: testConfig({ TRUST_PROXY: '10.213.0.2' }) });
      const proxy = '10.213.0.2';
      for (let i = 0; i < 10; i += 1) {
        const headers = { 'x-forwarded-for': '203.0.113.5' };
        expect(await status(login(app, `nobody-${i}`, wrong, proxy, headers))).toBe(401);
      }
      expect(
        await status(login(app, 'nobody', wrong, proxy, { 'x-forwarded-for': '203.0.113.5' })),
      ).toBe(429);
      expect(
        await status(login(app, 'nobody', wrong, proxy, { 'x-forwarded-for': '203.0.113.6' })),
      ).toBe(401);
    });

    it('resets after 15 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) await login(app, `nobody-${i}`, wrong);
      expect(await status(login(app, 'nobody', wrong))).toBe(429);
      vi.advanceTimersByTime(15 * MINUTE - 1000);
      expect(await status(login(app, 'nobody', wrong))).toBe(429);
      vi.advanceTimersByTime(2000);
      expect(await status(login(app, 'nobody', wrong))).toBe(401);
    });
  });

  describe('per IPv6 /48', () => {
    it('answers the 101st attempt from one /48 with 429 while another /48 passes', async () => {
      const app = await appFor();
      // Distinct /64 networks of one /48, so the per-address limit does not bind first.
      for (let i = 0; i < 100; i += 1) {
        const address = `2001:db8:1:${(i + 1).toString(16)}::1`;
        expect(await status(login(app, `nobody-${i}`, wrong, address))).toBe(401);
      }
      expectLimited(await login(app, 'nobody', wrong, '2001:db8:1:ffff::1'));
      expect(await status(login(app, 'nobody', wrong, '2001:db8:2::1'))).toBe(401);
    });
  });

  describe('per username', () => {
    it('answers the 11th attempt on one username from different addresses with 429', async () => {
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, 'ghost', wrong, `198.51.100.${i + 10}`))).toBe(401);
      }
      expectLimited(await login(app, 'ghost', wrong, '198.51.100.50'));
    });

    it('counts an unknown name like a known one and answers alike', async () => {
      const app = await appFor();
      const known = await createTestUser(db, {
        username: 'alice',
        password,
        passwords: fakePasswords(),
      });
      const answers: unknown[] = [];
      for (const name of [known.username, 'ghost']) {
        for (let i = 0; i < 10; i += 1) await login(app, name, wrong, `198.51.100.${i + 10}`);
        const response = expectLimited(await login(app, name, wrong, '198.51.100.99'));
        const body = response.json<Record<string, unknown>>();
        answers.push({ ...body, instance: undefined, requestId: undefined });
      }
      expect(answers[0]).toEqual(answers[1]);
    });

    it('shares one counter between spellings of a name', async () => {
      const app = await appFor();
      const names = ['Alice', 'ALICE', 'alice'];
      for (let i = 0; i < 10; i += 1) {
        await login(app, names[i % 3], wrong, `198.51.100.${i + 10}`);
      }
      expect(await status(login(app, 'aLiCe', wrong, '198.51.100.99'))).toBe(429);
    });

    it('never fills the counter with successful sign-ins', async () => {
      const app = await appFor();
      const u = await createTestUser(db, {
        username: 'carol',
        password,
        passwords: fakePasswords(),
      });
      for (let i = 0; i < 15; i += 1) {
        expect(await status(login(app, u.username, password, `198.51.100.${i + 10}`))).toBe(201);
      }
      // The whole budget is still there for wrong passwords: ten 401s, then the 429.
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, u.username, wrong, `198.51.100.${i + 100}`))).toBe(401);
      }
      expectLimited(await login(app, u.username, wrong, '198.51.100.100'));
    });

    it('lets the right password through from another address while failures fill the counter', async () => {
      const app = await appFor();
      const u = await createTestUser(db, {
        username: 'erin',
        password,
        passwords: fakePasswords(),
      });
      const attacker = '198.51.100.1';
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, u.username, wrong, attacker))).toBe(401);
      }
      // The address limit holds the attacker, and the right password from there too.
      expectLimited(await login(app, u.username, password, attacker));
      // The owner, from an address without failures, still signs in.
      expect(await status(login(app, u.username, password, '203.0.113.5'))).toBe(201);
      expect(await status(login(app, 'Erin', password, '203.0.113.5'))).toBe(201);
      // The successful sign-ins gave their attempts back: the counter is still full.
      expectLimited(await login(app, u.username, wrong, '198.51.100.2'));
    });

    it('refuses the right password from an address that failed, while the counter is full', async () => {
      const app = await appFor();
      const u = await createTestUser(db, {
        username: 'frank',
        password,
        passwords: fakePasswords(),
      });
      // Three failures from A and seven from others: A's own address limit is not reached.
      const a = '198.51.100.1';
      for (let i = 0; i < 3; i += 1) {
        expect(await status(login(app, u.username, wrong, a))).toBe(401);
      }
      for (let i = 0; i < 7; i += 1) {
        expect(await status(login(app, u.username, wrong, `198.51.100.${i + 10}`))).toBe(401);
      }
      const refused = expectLimited(await login(app, u.username, password, a));
      // The refusal of A looks like any other refused attempt.
      const other = expectLimited(await login(app, u.username, wrong, '198.51.100.10'));
      const shape = (r: typeof refused) => ({
        ...r.json<Record<string, unknown>>(),
        instance: undefined,
        requestId: undefined,
        retryAfter: undefined,
      });
      expect(shape(refused)).toEqual(shape(other));
      // Once the window has passed, A is no longer marked and signs in.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.advanceTimersByTime(15 * MINUTE + 1000);
      expect(await status(login(app, u.username, password, a))).toBe(201);
    });

    it('answers a wrong password over the full counter with the same 429 and marks the address', async () => {
      const verify = vi.fn((hash: string, pass: string) =>
        Promise.resolve(hash === `$argon2id$fake$${pass}`),
      );
      const app = await appFor({ passwords: { ...fakePasswords(), verify } });
      const u = await createTestUser(db, {
        username: 'grace',
        password,
        passwords: fakePasswords(),
      });
      for (let i = 0; i < 10; i += 1) await login(app, u.username, wrong, `198.51.100.${i + 10}`);
      verify.mockClear();
      const b = '203.0.113.7';
      // From a fresh address the wrong password is verified, then refused like any other.
      expectLimited(await login(app, u.username, wrong, b));
      expect(verify).toHaveBeenCalledTimes(1);
      // B now has a failure: its next attempt is refused before any verification.
      expectLimited(await login(app, u.username, password, b));
      expect(verify).toHaveBeenCalledTimes(1);
    });

    it('lets only one of parallel attempts from a fresh address through a full counter', async () => {
      const releases: (() => void)[] = [];
      const verify = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            releases.push(() => {
              resolve(false);
            });
          }),
      );
      const app = await appFor({ passwords: { ...fakePasswords(), verify } });
      await createTestUser(db, { username: 'heidi', password, passwords: fakePasswords() });
      for (let i = 0; i < 10; i += 1) {
        const pending = login(app, 'heidi', wrong, `198.51.100.${i + 10}`);
        await vi.waitFor(() => {
          expect(releases.length).toBe(1);
        });
        releases.shift()?.();
        expect(await status(pending)).toBe(401);
      }
      verify.mockClear();
      const parallel = Array.from({ length: 5 }, () => login(app, 'heidi', wrong, '203.0.113.8'));
      await vi.waitFor(() => {
        expect(releases.length).toBe(1);
      });
      releases.shift()?.();
      const answers = await Promise.all(parallel);
      expect(answers.map((r) => r.statusCode)).toEqual([429, 429, 429, 429, 429]);
      expect(verify).toHaveBeenCalledTimes(1);
    });

    it('verifies at most 10 guesses from 50 addresses past a full counter, then refuses all before verifying', async () => {
      const verify = vi.fn((hash: string, pass: string) =>
        Promise.resolve(hash === `$argon2id$fake$${pass}`),
      );
      const app = await appFor({ passwords: { ...fakePasswords(), verify } });
      const u = await createTestUser(db, {
        username: 'judy',
        password,
        passwords: fakePasswords(),
      });
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, u.username, wrong, `198.51.100.${i + 10}`))).toBe(401);
      }
      verify.mockClear();
      for (let i = 0; i < 50; i += 1) {
        expectLimited(await login(app, u.username, wrong, `203.0.113.${i + 1}`));
      }
      expect(verify).toHaveBeenCalledTimes(10);
      // The right password from yet another clean address is refused before verifying as well.
      expectLimited(await login(app, u.username, password, '192.0.2.200'));
      expect(verify).toHaveBeenCalledTimes(10);
    });

    it('lets the owner in from a clean network while the overflow budget lasts', async () => {
      const app = await appFor();
      const u = await createTestUser(db, { username: 'kim', password, passwords: fakePasswords() });
      for (let i = 0; i < 10; i += 1) await login(app, u.username, wrong, `198.51.100.${i + 10}`);
      for (let i = 0; i < 9; i += 1) {
        expectLimited(await login(app, u.username, wrong, `203.0.113.${i + 1}`));
      }
      // One overflow attempt is left; the owner's correct password gives it back each time.
      expect(await status(login(app, u.username, password, '192.0.2.10'))).toBe(201);
      expect(await status(login(app, u.username, password, '192.0.2.11'))).toBe(201);
      expectLimited(await login(app, u.username, wrong, '203.0.113.50'));
      // Now the overflow is used up too: nobody is verified until the window ends.
      expectLimited(await login(app, u.username, password, '192.0.2.12'));
    });

    it('answers a slow wrong password past a full counter with the Retry-After of a refusal at that moment', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const releases: (() => void)[] = [];
      const slowPassword = 'probe-slow-password-5e1a';
      const base = fakePasswords();
      const app = await appFor({
        passwords: {
          ...base,
          verify: (hash, pass) =>
            pass === slowPassword
              ? new Promise<boolean>((resolve) => {
                  releases.push(() => {
                    resolve(false);
                  });
                })
              : base.verify(hash, pass),
        },
      });
      const u = await createTestUser(db, { username: 'leo', password, passwords: base });
      for (let i = 0; i < 10; i += 1) await login(app, u.username, wrong, `198.51.100.${i + 10}`);
      const slow = login(app, u.username, slowPassword, '203.0.113.9');
      await vi.waitFor(() => {
        expect(releases.length).toBe(1);
      });
      vi.advanceTimersByTime(5 * MINUTE);
      const refused = expectLimited(await login(app, u.username, wrong, '198.51.100.10'));
      releases.shift()?.();
      const late = expectLimited(await slow);
      expect(late.headers['retry-after']).toBe(refused.headers['retry-after']);
      expect(Number(late.headers['retry-after'])).toBeLessThanOrEqual(10 * 60);
    });

    it('limits before any password check once the address has failed', async () => {
      const verify = vi.fn((): Promise<boolean> => Promise.resolve(false));
      const verifyDummy = vi.fn((): Promise<false> => Promise.resolve(false));
      const app = await appFor({
        passwords: { ...fakePasswords(), verify, verifyDummy },
      });
      await createTestUser(db, { username: 'dave', password, passwords: fakePasswords() });
      for (let i = 0; i < 10; i += 1) await login(app, 'dave', wrong, `198.51.100.${i + 10}`);
      expect(verify).toHaveBeenCalledTimes(10);
      // From addresses that already failed, nothing more is verified.
      await login(app, 'dave', wrong, '198.51.100.10');
      await login(app, 'dave', password, '198.51.100.11');
      expect(verify).toHaveBeenCalledTimes(10);
      await login(app, 'ghost-name', wrong, '198.51.100.98');
      expect(verifyDummy).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 10; i += 1) await login(app, 'ghost', wrong, `198.51.100.${i + 110}`);
      expect(verifyDummy).toHaveBeenCalledTimes(11);
      await login(app, 'ghost', wrong, '198.51.100.110');
      expect(verifyDummy).toHaveBeenCalledTimes(11);
    });

    it('gives the attempt back when the hashing queue is full (503)', async () => {
      let full = true;
      const base = fakePasswords();
      const app = await appFor({
        passwords: {
          ...base,
          verify: (hash, pass) =>
            full ? Promise.reject(problem.unavailable()) : base.verify(hash, pass),
        },
      });
      await createTestUser(db, { username: 'ivan', password, passwords: base });
      for (let i = 0; i < 12; i += 1) {
        expect(await status(login(app, 'ivan', wrong, `198.51.100.${i + 10}`))).toBe(503);
      }
      full = false;
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, 'ivan', wrong, `198.51.100.${i + 30}`))).toBe(401);
      }
      expect(await status(login(app, 'ivan', wrong, '198.51.100.30'))).toBe(429);
    });

    it('makes no counter for a name that cannot exist', async () => {
      const app = await appFor();
      // Different addresses: only the username counter could stop these.
      for (let i = 0; i < 15; i += 1) {
        expect(await status(login(app, 'bad name!', wrong, `198.51.100.${i + 10}`))).toBe(401);
      }
      // A valid name still has all its attempts afterwards.
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, 'bad-name', wrong, `198.51.100.${i + 100}`))).toBe(401);
      }
      expect(await status(login(app, 'bad-name', wrong, '198.51.100.200'))).toBe(429);
    });

    it('resets after 15 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) await login(app, 'ghost', wrong, `198.51.100.${i + 10}`);
      expect(await status(login(app, 'ghost', wrong, '198.51.100.99'))).toBe(429);
      vi.advanceTimersByTime(15 * MINUTE + 1000);
      expect(await status(login(app, 'ghost', wrong, '198.51.100.99'))).toBe(401);
    });

    it('keeps the counters in memory: a new app starts with fresh ones', async () => {
      const first = await appFor();
      for (let i = 0; i < 10; i += 1) await login(first, 'ghost', wrong, `198.51.100.${i + 10}`);
      expect(await status(login(first, 'ghost', wrong, '198.51.100.99'))).toBe(429);
      const second = await appFor();
      expect(await status(login(second, 'ghost', wrong, '198.51.100.99'))).toBe(401);
    });
  });

  describe('public limit', () => {
    it('counts sign-ins with the other public routes: the 121st call per minute gets 429', async () => {
      const app = await appFor();
      const address = '198.51.100.77';
      for (let i = 0; i < 110; i += 1) {
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/openapi.json',
          remoteAddress: address,
        });
        expect(response.statusCode).toBe(200);
      }
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, `nobody-${i}`, wrong, address))).toBe(401);
      }
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/openapi.json',
        remoteAddress: address,
      });
      expectLimited(response);
    });
  });

  describe('hashing bound', () => {
    it('lets two verifications run and the rest wait while ten sign-ins are in flight', async () => {
      // The real gate with its production size; the work behind it waits on a deferred promise.
      const gate = createHashingGate({ concurrency: 2, queue: 32 });
      const releases: (() => void)[] = [];
      const held = (): Promise<false> =>
        gate.run(
          () =>
            new Promise<false>((resolve) => {
              releases.push(() => {
                resolve(false);
              });
            }),
        );
      const app = await appFor({
        passwords: { ...fakePasswords(), verifyDummy: held, verify: held },
      });
      const responses = Array.from({ length: 10 }, (_, i) =>
        login(app, `ghost-${i}`, wrong, `198.51.100.${i + 10}`),
      );
      await vi.waitFor(() => {
        expect(gate.stats()).toMatchObject({ running: 2, waiting: 8 });
      });
      // Releasing one work item lets the next waiter in: still two running.
      while (gate.stats().running > 0) {
        releases.shift()?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect((await Promise.all(responses)).map((r) => r.statusCode)).toEqual(
        Array.from({ length: 10 }, () => 401),
      );
      expect(gate.stats()).toMatchObject({ running: 0, waiting: 0, peak: 2 });
    });
  });
});
