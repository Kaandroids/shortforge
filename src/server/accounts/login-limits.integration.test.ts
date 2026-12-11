import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemSchema } from '../../shared/problem.js';
import { runMigrations, setLogger, type Config, type Db } from '../operations/index.js';
import { buildTestApp } from '../test/app.js';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createAccounts } from './index.js';
import { LOGIN_USERNAME_LIMIT, loginUsernameKey } from './limits.js';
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

    it('counts successful sign-ins and never refunds them', async () => {
      const app = await appFor();
      const u = await createTestUser(db, {
        username: 'carol',
        password,
        passwords: fakePasswords(),
      });
      for (let i = 0; i < 10; i += 1) {
        expect(await status(login(app, u.username, password, `198.51.100.${i + 10}`))).toBe(201);
      }
      // The 11th is limited even with the right password.
      expectLimited(await login(app, u.username, password, '198.51.100.99'));
    });

    it('limits before any password check', async () => {
      const verify = vi.fn((): Promise<boolean> => Promise.resolve(false));
      const verifyDummy = vi.fn((): Promise<false> => Promise.resolve(false));
      const app = await appFor({
        passwords: { ...fakePasswords(), verify, verifyDummy },
      });
      await createTestUser(db, { username: 'dave', password, passwords: fakePasswords() });
      for (let i = 0; i < 10; i += 1) await login(app, 'dave', wrong, `198.51.100.${i + 10}`);
      expect(verify).toHaveBeenCalledTimes(10);
      await login(app, 'dave', wrong, '198.51.100.99');
      await login(app, 'ghost-name', wrong, '198.51.100.98');
      expect(verify).toHaveBeenCalledTimes(10);
      expect(verifyDummy).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 10; i += 1) await login(app, 'ghost', wrong, `198.51.100.${i + 110}`);
      expect(verifyDummy).toHaveBeenCalledTimes(11);
      await login(app, 'ghost', wrong, '198.51.100.199');
      expect(verifyDummy).toHaveBeenCalledTimes(11);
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
