import type { FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, type TestApp } from '../test/app.js';
import { stubAuthenticate } from '../test/auth.js';
import { testConfig } from '../test/config.js';
import { fixtureFeature, fixturePublicFeature } from '../test/fixture-routes.js';
import { z } from 'zod';
import type { ApiFeature, Authenticate, RouteLimit } from './index.js';
import { createAttemptLimit, routeLimitValue } from './rate-limit.js';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

async function start(overrides: Parameters<typeof buildTestApp>[0] = {}): Promise<TestApp> {
  current = await buildTestApp({
    features: [fixtureFeature(), fixturePublicFeature()],
    ...overrides,
  });
  return current;
}

const key1 = { authorization: 'Bearer test-key' };
const key2 = { authorization: 'Bearer test-key-2' };

function request(overrides: Record<string, unknown>): FastifyRequest {
  return { ip: '203.0.113.7', auth: null, ...overrides } as unknown as FastifyRequest;
}

describe('route limit keys', () => {
  const user = { auth: { user: { id: 'u9', username: 'x' }, via: 'key' } };

  it('counts by the user, or by the address without a caller', () => {
    expect(routeLimitValue(request(user))).toBe('user:u9');
    expect(routeLimitValue(request({}))).toBe('address:203.0.113.7');
    expect(routeLimitValue(request(user), 'address')).toBe('address:203.0.113.7');
    expect(routeLimitValue(request({ ip: '2001:db8:1:2::9' }), 'address')).toBe(
      'address:2001:db8:1:2::/64',
    );
  });

  it('normalises a function key to NFC and lowercase and prefixes it', () => {
    const value = routeLimitValue(request({}), () => 'ÉCLAIR');
    expect(value).toBe('fn:éclair');
  });

  it('replaces a key longer than 64 characters by its SHA-256 in hex', () => {
    expect(routeLimitValue(request({}), () => 'a'.repeat(64))).toBe(`fn:${'a'.repeat(64)}`);
    const long = routeLimitValue(request({}), () => 'A'.repeat(65));
    expect(long).toMatch(/^fn:[0-9a-f]{64}$/);
    expect(long).not.toContain('aaaa');
  });

  it('falls back to the caller key for undefined, empty and a throwing function', () => {
    expect(routeLimitValue(request(user), () => undefined)).toBe('user:u9');
    expect(routeLimitValue(request(user), () => '')).toBe('user:u9');
    expect(
      routeLimitValue(request({}), () => {
        throw new Error('no');
      }),
    ).toBe('address:203.0.113.7');
  });
});

describe('the limit of a key or session', () => {
  it('answers 429 after 600 calls with one Retry-After, and counts each key apart', async () => {
    const { app } = await start();
    for (let i = 0; i < 600; i += 1) {
      const ok = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key1 });
      expect(ok.statusCode).toBe(200);
    }
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key1 });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
    const body = blocked.json<{
      type: string;
      status: number;
      retryAfter: number;
      requestId: string;
    }>();
    expect(body.type).toBe('urn:shortforge:problem:rate-limited');
    expect(body.retryAfter).toBe(Number(blocked.headers['retry-after']));
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(body.requestId).toBe(blocked.headers['x-request-id']);
    expect(Object.keys(blocked.headers).filter((name) => name.startsWith('x-ratelimit'))).toEqual(
      [],
    );
    const other = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key2 });
    expect(other.statusCode).toBe(200);
  });

  it('counts a session apart from a key', async () => {
    const { app } = await start();
    for (let i = 0; i < 601; i += 1) {
      await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key1 });
    }
    const session = await app.inject({
      method: 'GET',
      url: '/api/v1/whoami',
      headers: { cookie: 'sf_session=test-session' },
    });
    expect(session.statusCode).toBe(200);
  });

  it('writes no limit header on an allowed call', async () => {
    const { app } = await start();
    const response = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key1 });
    expect(
      Object.keys(response.headers).filter((name) => /ratelimit|retry-after/.test(name)),
    ).toEqual([]);
  });
});

describe('failed authentication', () => {
  it('is counted per address, before the 401 is sent', async () => {
    const { app } = await start({ config: testConfig({ TRUST_PROXY: '127.0.0.1' }) });
    const call = (address: string) =>
      app.inject({
        method: 'GET',
        url: '/api/v1/whoami',
        headers: { 'x-forwarded-for': address },
      });
    for (let i = 0; i < 600; i += 1) expect((await call('198.51.100.1')).statusCode).toBe(401);
    expect((await call('198.51.100.1')).statusCode).toBe(429);
    expect((await call('198.51.100.2')).statusCode).toBe(401);
  });

  it('is counted per address when the authenticator throws the 401', async () => {
    const { problem } = await import('../../shared/problem.js');
    const { app } = await start({
      authenticate: () => Promise.reject(problem.unauthenticated()),
    });
    for (let i = 0; i < 600; i += 1) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/whoami' })).statusCode).toBe(401);
    }
    expect((await app.inject({ method: 'GET', url: '/api/v1/whoami' })).statusCode).toBe(429);
  });
});

describe('the limit of routes without credentials', () => {
  it('is shared by the public routes, 120 per address', async () => {
    const { app } = await start();
    for (let i = 0; i < 120; i += 1) {
      const url = i % 2 === 0 ? '/api/v1/site' : '/api/v1/public/stats/abc';
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
    }
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/site' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/stats/abc' })).statusCode).toBe(
      429,
    );
  });

  it('is counted per address', async () => {
    const { app } = await start();
    for (let i = 0; i < 121; i += 1) {
      await app.inject({ method: 'GET', url: '/api/v1/site', remoteAddress: '198.51.100.1' });
    }
    const other = await app.inject({
      method: 'GET',
      url: '/api/v1/site',
      remoteAddress: '198.51.100.2',
    });
    expect(other.statusCode).toBe(200);
  });

  it('is shared by two addresses of one IPv6 /64, not by another /64', async () => {
    const { app } = await start();
    for (let i = 0; i < 120; i += 1) {
      const remoteAddress = i % 2 === 0 ? '2001:db8:1:2::1' : '2001:DB8:1:2:ffff::2';
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/site', remoteAddress })).statusCode,
      ).toBe(200);
    }
    const sameNetwork = await app.inject({
      method: 'GET',
      url: '/api/v1/site',
      remoteAddress: '2001:db8:1:2:aaaa:bbbb:cccc:dddd',
    });
    expect(sameNetwork.statusCode).toBe(429);
    const otherNetwork = await app.inject({
      method: 'GET',
      url: '/api/v1/site',
      remoteAddress: '2001:db8:1:3::1',
    });
    expect(otherNetwork.statusCode).toBe(200);
  });

  it('counts an IPv4-mapped address as the IPv4 address', async () => {
    const { app } = await start();
    for (let i = 0; i < 120; i += 1) {
      await app.inject({ method: 'GET', url: '/api/v1/site', remoteAddress: '198.51.100.5' });
    }
    const mapped = await app.inject({
      method: 'GET',
      url: '/api/v1/site',
      remoteAddress: '::ffff:198.51.100.5',
    });
    expect(mapped.statusCode).toBe(429);
  });
});

describe('the limit option of a route', () => {
  it('refuses the 4th call while the caller still has room, with no plugin header', async () => {
    const { app } = await start();
    for (let i = 0; i < 3; i += 1) {
      const ok = await app.inject({ method: 'GET', url: '/api/v1/limited', headers: key1 });
      expect(ok.statusCode).toBe(200);
      expect(Object.keys(ok.headers).filter((name) => name.startsWith('x-ratelimit'))).toEqual([]);
    }
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/limited', headers: key1 });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
    expect(Object.keys(blocked.headers).filter((name) => name.startsWith('x-ratelimit'))).toEqual(
      [],
    );
    const elsewhere = await app.inject({ method: 'GET', url: '/api/v1/whoami', headers: key1 });
    expect(elsewhere.statusCode).toBe(200);
    const otherUser = await app.inject({ method: 'GET', url: '/api/v1/limited', headers: key2 });
    expect(otherUser.statusCode).toBe(200);
  });

  it('shares the counter of a GET route with its HEAD route', async () => {
    const { app } = await start();
    for (let i = 0; i < 3; i += 1) {
      await app.inject({ method: 'HEAD', url: '/api/v1/limited', headers: key1 });
    }
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/limited', headers: key1 });
    expect(blocked.statusCode).toBe(429);
  });

  it('is never acted on by the plugin: config.limit is not config.rateLimit', async () => {
    const { app } = await start();
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).toContain('limited');
    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({ method: 'GET', url: '/api/v1/limited', headers: key2 });
      expect(response.headers['x-ratelimit-limit']).toBeUndefined();
      expect(response.headers['x-ratelimit-remaining']).toBeUndefined();
      expect(response.headers['x-ratelimit-reset']).toBeUndefined();
    }
  });
});

describe('a shared bucket', () => {
  it('counts the routes of one bucket together, per caller', async () => {
    const { app } = await start();
    const call = (url: string, headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: `/api/v1/${url}`, headers });
    expect((await call('shared-one', key1)).statusCode).toBe(200);
    expect((await call('shared-two', key1)).statusCode).toBe(200);
    const blocked = await call('shared-one', key1);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
    expect((await call('shared-two', key1)).statusCode).toBe(429);
    expect((await call('shared-two', key2)).statusCode).toBe(200);
  });

  it('refuses at registration an entry of the bucket that differs', async () => {
    const entry = { max: 2, timeWindowMs: 60000, bucket: 'same' } as const;
    const build = async (first: RouteLimit, second: RouteLimit): Promise<void> => {
      const feature: ApiFeature = {
        name: 'clash',
        // Inside a promise, so that a refusal at registration rejects `ready()`.
        routes: (scope) =>
          Promise.resolve().then(() => {
            for (const [path, limit] of [
              ['/a', first],
              ['/b', second],
            ] as const) {
              scope.get(
                path,
                {
                  config: { limit },
                  schema: { summary: path, response: { 200: z.object({}) } },
                },
                () => ({}),
              );
            }
          }),
      };
      const { app } = await buildTestApp({ features: [feature] });
      try {
        await app.ready();
      } finally {
        await app.close();
      }
    };
    for (const name of ['Upper', 'with space', 'under_score', '']) {
      await expect(build({ ...entry, bucket: name }, { ...entry, bucket: name })).rejects.toThrow(
        /bucket name/,
      );
    }
    await expect(
      build({ ...entry, bucket: 'ok-1' }, { ...entry, bucket: 'ok-2' }),
    ).resolves.toBeUndefined();
    const twice: ApiFeature = {
      name: 'twice',
      routes: (scope) =>
        Promise.resolve().then(() => {
          scope.get(
            '/t',
            {
              config: { limit: [entry, { ...entry, key: 'address' }] },
              schema: { summary: 't', response: { 200: z.object({}) } },
            },
            () => ({}),
          );
        }),
    };
    await expect(
      (async () => {
        const { app: twiceApp } = await buildTestApp({ features: [twice] });
        try {
          await twiceApp.ready();
        } finally {
          await twiceApp.close();
        }
      })(),
    ).rejects.toThrow(/used twice/);
    const fn = (): string => 'x';
    for (const other of [
      { ...entry, max: 3 },
      { ...entry, timeWindowMs: 1000 },
      { ...entry, key: 'address' as const },
    ]) {
      await expect(build(entry, other)).rejects.toThrow(/bucket "same"/);
    }
    await expect(build({ ...entry, key: fn }, { ...entry, key: () => 'x' })).rejects.toThrow(
      /bucket "same"/,
    );
    await build(entry, { ...entry });
    await build({ ...entry, key: fn }, { ...entry, key: fn });
  });
});

describe('the limit of an address', () => {
  it('answers 429 from the 1201st request in a minute, also on an unknown path, without authenticating', async () => {
    const authenticate = vi.fn<Authenticate>(stubAuthenticate);
    const { app } = await start({ authenticate });
    for (let i = 0; i < 1200; i += 1) {
      const response = await app.inject({ method: 'GET', url: '/api/v1/unknown' });
      expect(response.statusCode).toBe(404);
    }
    for (const url of ['/api/v1/unknown', '/api/v1/whoami']) {
      const blocked = await app.inject({ method: 'GET', url, headers: key1 });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
      expect(blocked.json<{ type: string }>().type).toBe('urn:shortforge:problem:rate-limited');
    }
    expect(authenticate).not.toHaveBeenCalled();
    const other = await app.inject({
      method: 'GET',
      url: '/api/v1/unknown',
      remoteAddress: '198.51.100.77',
    });
    expect(other.statusCode).toBe(404);
  });

  it('does not limit anything outside /api/v1', async () => {
    const { app } = await start();
    for (let i = 0; i < 1210; i += 1) {
      await app.inject({ method: 'GET', url: '/api/v1/unknown' });
    }
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
  });
});

describe('network route limit key', () => {
  it('counts an IPv6 request by its /48 and an IPv4 one by its address', () => {
    expect(routeLimitValue(request({ ip: '2001:db8:1:2::9' }), 'network')).toBe(
      'network:2001:db8:1::/48',
    );
    expect(routeLimitValue(request({}), 'network')).toBe('network:203.0.113.7');
  });
});

describe('createAttemptLimit', () => {
  const WINDOW = 15 * 60_000;
  function limit(size = 100) {
    let time = 1_000_000;
    const store = createAttemptLimit({ max: 3, timeWindowMs: WINDOW, size, now: () => time });
    return {
      store,
      advance: (ms: number): void => {
        time += ms;
      },
    };
  }
  function retryAfter(fn: () => void): number {
    try {
      fn();
    } catch (error) {
      return Number((error as { retryAfter?: number }).retryAfter);
    }
    return 0;
  }

  it('lets max attempts through and throws on the next with the seconds left', () => {
    const { store, advance } = limit();
    for (let i = 0; i < 3; i += 1) store.count('alice');
    advance(60_000);
    expect(retryAfter(() => store.count('alice'))).toBe(840);
  });

  it('starts a fresh window once the window has passed', () => {
    const { store, advance } = limit();
    for (let i = 0; i < 4; i += 1) retryAfter(() => store.count('alice'));
    advance(WINDOW);
    expect(() => {
      store.count('alice');
    }).not.toThrow();
  });

  it('gives one attempt back, never below zero', () => {
    const { store } = limit();
    for (let i = 0; i < 3; i += 1) store.count('alice');
    store.refund('alice');
    expect(() => {
      store.count('alice');
    }).not.toThrow();
    for (let i = 0; i < 10; i += 1) store.refund('bob');
    for (let i = 0; i < 3; i += 1) store.count('bob');
    expect(retryAfter(() => store.count('bob'))).toBeGreaterThan(0);
    expect(() => {
      store.refund('nobody');
    }).not.toThrow();
  });

  it('gives back only while the window that `count` returned is current', () => {
    const { store, advance } = limit();
    const first = store.count('alice');
    expect(store.window('alice')).toBe(first);
    advance(WINDOW);
    expect(store.window('alice')).toBeUndefined();
    for (let i = 0; i < 3; i += 1) store.count('alice');
    // The attempt of the old window gives nothing back in the new one.
    store.refund('alice', first);
    expect(retryAfter(() => store.count('alice'))).toBeGreaterThan(0);
    const current = store.window('alice');
    store.refund('alice', current);
    store.refund('alice', current);
    expect(() => {
      store.count('alice');
    }).not.toThrow();
  });

  it('builds the refusal that counting would throw now, without counting', () => {
    const { store, advance } = limit();
    for (let i = 0; i < 2; i += 1) store.count('alice');
    expect(store.refusal('alice')).toBeUndefined();
    store.count('alice');
    advance(60_000);
    expect(store.refusal('alice')?.retryAfter).toBe(840);
    advance(60_000);
    const refusal = store.refusal('alice');
    expect(refusal?.status).toBe(429);
    expect(refusal?.retryAfter).toBe(retryAfter(() => store.count('alice')));
    expect(store.refusal('nobody')).toBeUndefined();
  });

  it('holds a key while it has a counted attempt in its window, without counting', () => {
    const { store, advance } = limit();
    expect(store.holds('alice')).toBe(false);
    store.count('Alice');
    expect(store.holds('alice')).toBe(true);
    // Asking changes nothing: the budget is still two more attempts.
    for (let i = 0; i < 5; i += 1) store.holds('alice');
    store.count('alice');
    store.count('alice');
    expect(retryAfter(() => store.count('alice'))).toBeGreaterThan(0);
    for (let i = 0; i < 4; i += 1) store.refund('alice');
    expect(store.holds('alice')).toBe(false);
    store.count('alice');
    advance(WINDOW);
    expect(store.holds('alice')).toBe(false);
  });

  it('drops the oldest entry when the store is over its size', () => {
    const { store } = limit(2);
    for (let i = 0; i < 3; i += 1) store.count('a');
    store.count('b');
    store.count('c');
    // `a` was the oldest and lost its counter: three fresh attempts fit again.
    for (let i = 0; i < 3; i += 1) {
      expect(() => {
        store.count('a');
      }).not.toThrow();
    }
  });

  it('keeps an entry that was used recently', () => {
    const { store } = limit(2);
    for (let i = 0; i < 2; i += 1) store.count('a');
    store.count('b');
    store.count('a');
    store.count('c');
    expect(retryAfter(() => store.count('a'))).toBeGreaterThan(0);
  });

  it('normalises keys to NFC and lower case, and hashes a long key', () => {
    const { store } = limit();
    store.count('ÉCLAIR');
    store.count('e\u0301clair');
    store.count('éclair');
    expect(retryAfter(() => store.count('Éclair'))).toBeGreaterThan(0);
    for (let i = 0; i < 3; i += 1) store.count('x'.repeat(100));
    expect(retryAfter(() => store.count('X'.repeat(100)))).toBeGreaterThan(0);
  });
});
