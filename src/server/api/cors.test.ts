import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../test/app.js';
import { testConfig } from '../test/config.js';
import { fixtureFeature } from '../test/fixture-routes.js';
import { parseConfig } from '../operations/index.js';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

const listed = 'https://app.example';

async function start(origins?: string): Promise<TestApp> {
  current = await buildTestApp({
    config: testConfig(origins === undefined ? {} : { CORS_ORIGINS: origins }),
    features: [fixtureFeature()],
  });
  return current;
}

const preflight = {
  origin: listed,
  'access-control-request-method': 'POST',
  'access-control-request-headers': 'authorization',
};

describe('CORS', () => {
  it('adds no CORS header and no Vary: Origin when CORS_ORIGINS is unset', async () => {
    const { app } = await start();
    for (const url of ['/api/v1/whoami', '/api/v1/missing', '/api/v1/openapi.json']) {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: { origin: listed, authorization: 'Bearer test-key' },
      });
      const names = Object.keys(response.headers).filter((name) =>
        name.startsWith('access-control'),
      );
      expect(names).toEqual([]);
      expect(response.headers['vary']).toBeUndefined();
    }
    const options = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/things',
      headers: preflight,
    });
    expect(options.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight from a listed origin with 204 and the agreed headers', async () => {
    const { app } = await start(listed);
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/things',
      headers: preflight,
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(listed);
    expect(response.headers['access-control-max-age']).toBe('600');
    expect(response.headers['access-control-allow-methods']).toBe(
      'GET, POST, PATCH, DELETE, OPTIONS',
    );
    expect(response.headers['access-control-allow-headers']).toBe('Authorization, Content-Type');
    expect(response.headers['access-control-expose-headers']).toBe('X-Request-Id, Retry-After');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    expect(response.headers['vary']).toContain('Origin');
  });

  it('adds the origin and exposed headers to a normal answer, never credentials', async () => {
    const { app } = await start(`${listed},https://other.example`);
    for (const origin of [listed, 'https://other.example']) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/whoami',
        headers: { origin, authorization: 'Bearer test-key' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
      expect(response.headers['access-control-expose-headers']).toBe('X-Request-Id, Retry-After');
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
      expect(response.headers['vary']).toBe('Origin');
    }
  });

  it('gives an unlisted origin no CORS header, also on a preflight and an error', async () => {
    const { app } = await start(listed);
    for (const origin of ['https://evil.example', 'https://app.example.evil.example', 'null']) {
      for (const request of [
        { method: 'GET' as const, url: '/api/v1/whoami' },
        { method: 'GET' as const, url: '/api/v1/missing' },
        { method: 'OPTIONS' as const, url: '/api/v1/things' },
      ]) {
        const response = await app.inject({
          ...request,
          headers: { ...preflight, origin },
        });
        const names = Object.keys(response.headers).filter((name) =>
          name.startsWith('access-control'),
        );
        expect(names).toEqual([]);
        expect(response.headers['access-control-allow-origin']).toBeUndefined();
      }
    }
  });

  it('answers an OPTIONS request of a listed origin without a request method with 204 and no credentials', async () => {
    const { app } = await start(listed);
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/things',
      headers: { origin: listed },
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('answers an OPTIONS request that is no preflight with a Problem, not plain text', async () => {
    const { app } = await start(listed);
    const response = await app.inject({ method: 'OPTIONS', url: '/api/v1/things' });
    expect(response.statusCode).toBe(405);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    const missing = await app.inject({ method: 'OPTIONS', url: '/api/v1/nowhere' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toBe('application/problem+json; charset=utf-8');
  });

  it('does not rate limit preflights, so a client can read a 429', async () => {
    const { app } = await start(listed);
    for (let i = 0; i < 1250; i += 1) {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/things',
        headers: preflight,
      });
      expect(response.statusCode).toBe(204);
    }
    const blocked = await app.inject({
      method: 'GET',
      url: '/api/v1/missing',
      headers: { origin: listed },
    });
    expect(blocked.statusCode).toBe(404);
  });

  it('lets a client read a 429', async () => {
    const { app } = await start(listed);
    let last = await app.inject({
      method: 'GET',
      url: '/api/v1/missing',
      headers: { origin: listed },
    });
    for (let i = 0; i < 1200; i += 1) {
      last = await app.inject({
        method: 'GET',
        url: '/api/v1/missing',
        headers: { origin: listed },
      });
    }
    expect(last.statusCode).toBe(429);
    expect(last.headers['access-control-allow-origin']).toBe(listed);
  });

  it('cannot be configured with * or with credentials', () => {
    const result = parseConfig({
      PUBLIC_URL: 'http://localhost:3000',
      DATABASE_URL: 'postgres://localhost/x',
      CORS_ORIGINS: '*',
    });
    expect(result.ok).toBe(false);
  });
});
