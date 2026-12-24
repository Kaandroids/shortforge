import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp } from './test/app.js';
import { testConfig } from './test/config.js';
import { captureLogger } from './test/capture-logger.js';

const webRoot = mkdtempSync(join(tmpdir(), 'shortforge-web-'));
writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Shortforge</title>');
writeFileSync(join(webRoot, 'color-scheme.js'), 'document.documentElement.dataset.x = "1";');

afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
});

let app: FastifyInstance | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function build(
  options: Parameters<typeof buildTestApp>[0] = {},
): Promise<{ app: FastifyInstance; lines: Record<string, unknown>[] }> {
  const built = await buildTestApp({ webRoot, ...options });
  app = built.app;
  return built;
}

describe('GET /healthz', () => {
  it('answers 200 with the version, the database state and the client address', async () => {
    const { app } = await build({ version: '1.2.3' });
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      remoteAddress: '203.0.113.7',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      status: 'ok',
      version: '1.2.3',
      database: 'ok',
      clientAddress: '203.0.113.7',
      viaTrustedProxy: false,
    });
  });

  it('answers 503 with database unreachable when the check fails', async () => {
    const { app } = await build({ database: { check: () => Promise.reject(new Error('down')) } });
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      remoteAddress: '203.0.113.7',
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      status: 'unavailable',
      version: '1.2.3',
      database: 'unreachable',
      clientAddress: '203.0.113.7',
      viaTrustedProxy: false,
    });
  });

  it('answers 503 within the time limit when the database does not answer', async () => {
    const limits: (number | undefined)[] = [];
    const { app } = await build({
      database: {
        check: (timeoutMs?: number) => {
          limits.push(timeoutMs);
          return new Promise((_, reject) =>
            setTimeout(() => reject(new Error('timeout')), timeoutMs ?? 2000),
          );
        },
      },
    });
    const started = Date.now();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(503);
    // The check is bounded by the limit the app passes; the wall-clock bound only catches a
    // missing limit and leaves room for a loaded CI runner.
    expect(limits.every((limit) => limit === undefined || limit <= 2000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(6000);
  });

  describe('client address', () => {
    it('resolves the address through a trusted proxy and says so', async () => {
      const { app } = await build({ config: testConfig({ TRUST_PROXY: '10.213.0.2' }) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.213.0.2',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(response.json()).toMatchObject({
        clientAddress: '203.0.113.7',
        viaTrustedProxy: true,
      });
    });

    it('ignores X-Forwarded-For from a peer that is not trusted', async () => {
      const { app } = await build({ config: testConfig({ TRUST_PROXY: '10.213.0.2' }) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.213.0.1',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(response.json()).toMatchObject({
        clientAddress: '10.213.0.1',
        viaTrustedProxy: false,
      });
    });

    it('does not report a trusted peer without X-Forwarded-For as via a proxy', async () => {
      const { app } = await build({ config: testConfig({ TRUST_PROXY: '10.213.0.2' }) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.213.0.2',
      });
      expect(response.json()).toMatchObject({
        clientAddress: '10.213.0.2',
        viaTrustedProxy: false,
      });
    });

    it('shows an IPv4-mapped peer as IPv4 and not as a proxy', async () => {
      const { app } = await build({ config: testConfig({ TRUST_PROXY: '10.0.0.0/8' }) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '::ffff:203.0.113.7',
      });
      expect(response.json()).toMatchObject({
        clientAddress: '203.0.113.7',
        viaTrustedProxy: false,
      });
    });

    it('trusts no proxy while TRUST_PROXY is unset', async () => {
      const { app } = await build({ config: testConfig({}) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(response.json()).toMatchObject({ clientAddress: '10.0.0.5', viaTrustedProxy: false });
    });

    it('ignores a private X-Forwarded-For from a private peer while TRUST_PROXY is unset', async () => {
      const { app } = await build({ config: testConfig({}) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '192.168.1.9' },
      });
      expect(response.json()).toMatchObject({ clientAddress: '10.0.0.5', viaTrustedProxy: false });
    });

    it('trusts no proxy with TRUST_PROXY=none', async () => {
      const { app } = await build({ config: testConfig({ TRUST_PROXY: 'none' }) });
      const response = await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(response.json()).toMatchObject({ clientAddress: '10.0.0.5', viaTrustedProxy: false });
    });

    it('never writes the address into a log line, at any level', async () => {
      const { app, lines } = await build({
        config: testConfig({ TRUST_PROXY: '10.213.0.2' }),
        database: { check: () => Promise.reject(new Error('down')) },
      });
      await app.inject({
        method: 'GET',
        url: '/healthz',
        remoteAddress: '10.213.0.2',
        headers: { 'x-forwarded-for': '198.51.100.9' },
      });
      expect(lines.length).toBeGreaterThan(0);
      expect(JSON.stringify(lines)).not.toContain('198.51.100.9');
      expect(JSON.stringify(lines)).not.toContain('10.213.0.2');
    });
  });

  it('logs a healthy probe at debug and the first failure once', async () => {
    let healthy = true;
    const { app, lines } = await build({
      database: { check: () => (healthy ? Promise.resolve() : Promise.reject(new Error('down'))) },
    });
    await app.inject({ method: 'GET', url: '/healthz' });
    expect(lines.filter((line) => line['msg'] === 'request').map((line) => line['level'])).toEqual([
      20,
    ]);
    healthy = false;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    await app.inject({ method: 'GET', url: '/healthz' });
    expect(lines.filter((line) => line['msg'] === 'database check failed')).toHaveLength(1);
  });
});

describe('admin app', () => {
  it('leaves / to the redirect module: without it there is no root route', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(404);
  });

  it.each(['/admin', '/admin/', '/admin/some/route', '/admin/links/example.com'])(
    'serves the shell at GET %s',
    async (url) => {
      const { app } = await build();
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.body).toContain('<title>Shortforge</title>');
    },
  );

  it('answers HEAD for a client-side route', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'HEAD', url: '/admin/some/route' });
    expect(response.statusCode).toBe(200);
  });

  it('serves the colour-scheme script as JavaScript', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/admin/color-scheme.js' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('javascript');
  });

  it('answers a client error from the static plugin as a client status, not logged as unexpected', async () => {
    const { app, lines } = await build();
    const response = await app.inject({
      method: 'GET',
      url: '/admin/color-scheme.js',
      headers: { 'if-match': '"x"' },
    });
    expect(response.statusCode).toBe(400);
    expect(lines.filter((line) => line['level'] === 'error')).toEqual([]);
  });

  it.each([
    '/admin/assets/missing.js',
    '/admin/assets/anything',
    '/admin/missing.png',
    '/admin/x/y.woff2',
  ])('answers 404 text for the missing file %s, with the headers', async (url) => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toBe('Not Found');
    expect(response.headers['x-request-id']).toMatch(uuid);
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('does not serve /admin when the folder is missing', async () => {
    const { app } = await build({ webRoot: join(webRoot, 'missing') });
    const response = await app.inject({ method: 'GET', url: '/admin/some/route' });
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain('Page not found');
  });
});

describe('not found', () => {
  it('answers the generic 404 page with the request id', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.body).toContain('<title>Page not found</title>');
    expect(response.body).toContain(`<code>${response.headers['x-request-id'] as string}</code>`);
  });

  it('answers a POST to an unknown path with the generic page, not the shell', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'POST', url: '/admin/x' });
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain('Page not found');
  });

  it('never takes more than 64 KB of body on an unknown path, inside /api/v1 or out', async () => {
    const { app } = await build();
    const body = JSON.stringify({ name: 'x'.repeat(70_000) });
    for (const url of ['/nope', '/admin/x', '/api/v1/nope']) {
      for (const contentType of ['application/json', 'text/plain']) {
        const response = await app.inject({
          method: 'POST',
          url,
          headers: { 'content-type': contentType },
          payload: body,
        });
        // Refused as too large, or answered 404 without the body being read: never parsed.
        expect([404, 413, 415]).toContain(response.statusCode);
        if (contentType === 'application/json') expect(response.statusCode).toBe(413);
      }
    }
  });

  it('still parses a body just under 64 KB on an unknown path, and answers 404', async () => {
    const { app } = await build();
    const response = await app.inject({
      method: 'POST',
      url: '/nope',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'x'.repeat(65_000) }),
    });
    expect(response.statusCode).toBe(404);
  });

  it('answers Problem Details not-found under /api/', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(response.json()).toMatchObject({
      type: 'urn:shortforge:problem:not-found',
      status: 404,
      requestId: response.headers['x-request-id'],
    });
  });
});

describe('request id and headers', () => {
  const baseline = "default-src 'self'; style-src 'self' 'unsafe-inline'";

  it.each([
    ['a success', '/healthz', 200],
    ['a 404', '/nope', 404],
    ['a static file', '/admin/color-scheme.js', 200],
    ['a missing admin file', '/admin/assets/x.js', 404],
    ['the app shell', '/admin/links', 200],
  ])('are on %s', async (_name, url, status) => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(status);
    expect(response.headers['x-request-id']).toMatch(uuid);
    expect(response.headers['content-security-policy']).toContain(baseline);
    expect(response.headers['content-security-policy']).toContain("base-uri 'none'");
    expect(response.headers['content-security-policy']).toContain("form-action 'self'");
    expect(response.headers['content-security-policy']).toContain("object-src 'none'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  it('give every request a fresh id and ignore the one that is sent', async () => {
    const { app } = await build();
    const first = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'attacker-id' },
    });
    const second = await app.inject({ method: 'GET', url: '/healthz' });
    expect(first.headers['x-request-id']).toMatch(uuid);
    expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
  });

  it('carry frame-ancestors on every response', async () => {
    const { app } = await build();
    for (const url of ['/admin', '/admin/color-scheme.js', '/nope', '/healthz', '/%zz']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
    }
  });

  it('send HSTS only when PUBLIC_URL is https', async () => {
    const plain = await build();
    expect(
      (await plain.app.inject({ method: 'GET', url: '/healthz' })).headers[
        'strict-transport-security'
      ],
    ).toBeUndefined();
    await plain.app.close();
    const secure = await build({ config: testConfig({ PUBLIC_URL: 'https://links.example.com' }) });
    expect(
      (await secure.app.inject({ method: 'GET', url: '/healthz' })).headers[
        'strict-transport-security'
      ],
    ).toBe('max-age=31536000');
  });
});

describe('HTTPS', () => {
  it('is never forced by the application: plain-HTTP requests with an https PUBLIC_URL get no redirect', async () => {
    const { app } = await build({
      config: testConfig({ PUBLIC_URL: 'https://links.example.com' }),
    });
    for (const url of ['/admin', '/api/v1/me']) {
      for (const headers of [{}, { 'x-forwarded-proto': 'http' }, { host: 'links.example.com' }]) {
        const response = await app.inject({ method: 'GET', url, headers });
        // No 3xx at all. This app has no accounts feature (so /api/v1/me answers 404); the
        // accounts app, signed out and in, is in session-routes.integration.test.ts.
        expect(Math.floor(response.statusCode / 100), url).not.toBe(3);
        expect(response.headers['location'], url).toBeUndefined();
      }
    }
  });
});

describe('unexpected errors', () => {
  async function withRoutes(options: Parameters<typeof buildTestApp>[0] = {}) {
    const built = await build(options);
    built.app.get('/boom', () => {
      throw new Error('boom-message-probe');
    });
    built.app.get('/api/v1/boom', () => {
      throw new Error('boom-message-probe');
    });
    built.app.get('/down', () => {
      throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:5432'), {
        code: 'ECONNREFUSED',
      });
    });
    built.app.get('/api/v1/down', () => {
      throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:5432'), {
        code: 'ECONNREFUSED',
      });
    });
    built.app.get('/teapot', () => {
      throw Object.assign(new Error('teapot-probe'), { code: 'FST_ERR_X', statusCode: 418 });
    });
    built.app.get('/api/v1/gone', () => {
      throw Object.assign(new Error('gone-probe'), {
        code: 'FST_ERR_CTP_BODY_TOO_LARGE',
        statusCode: 413,
      });
    });
    return built;
  }

  it('answers the generic HTML 500 page outside /api, with the title and request id only', async () => {
    const { app } = await withRoutes();
    const response = await app.inject({ method: 'GET', url: '/boom?probe=q1' });
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.body).toContain('<title>Something went wrong</title>');
    expect(response.body).toContain(response.headers['x-request-id'] as string);
    for (const probe of ['boom-message-probe', 'Error', 'at ', '/boom', 'q1']) {
      expect(response.body).not.toContain(probe);
    }
  });

  it('answers Problem Details server-error under /api/, with the same request id', async () => {
    const { app } = await withRoutes();
    const response = await app.inject({ method: 'GET', url: '/api/v1/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(response.json()).toMatchObject({
      type: 'urn:shortforge:problem:server-error',
      requestId: response.headers['x-request-id'],
    });
    expect(response.body).not.toContain('boom-message-probe');
  });

  it('logs the error once, with the request id, and the request line at error', async () => {
    const { app, lines } = await withRoutes();
    const response = await app.inject({ method: 'GET', url: '/boom' });
    const id = response.headers['x-request-id'];
    const failures = lines.filter((line) => line['msg'] === 'request failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ level: 50, requestId: id, err: { type: 'Error' } });
    const requests = lines.filter((line) => line['msg'] === 'request');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      level: 50,
      requestId: id,
      method: 'GET',
      route: '/boom',
      status: 500,
    });
  });

  it('answers 503 for an unreachable database in both forms, without its address', async () => {
    const { app } = await withRoutes();
    const page = await app.inject({ method: 'GET', url: '/down' });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('<title>Service unavailable</title>');
    expect(page.body).toContain('<h1>Service unavailable</h1>');
    expect(page.body).toContain('<p>Try again in a few minutes.</p>');
    expect(page.body).toContain(`<code>${page.headers['x-request-id'] as string}</code>`);
    const api = await app.inject({ method: 'GET', url: '/api/v1/down' });
    expect(api.statusCode).toBe(503);
    expect(api.json()).toMatchObject({ type: 'urn:shortforge:problem:unavailable', status: 503 });
    expect(page.body + api.body).not.toContain('10.0.0.9');
  });

  it('answers a client error without a slug as 400, and one with a slug by its status', async () => {
    const { app, lines } = await withRoutes();
    const teapot = await app.inject({ method: 'GET', url: '/teapot' });
    expect(teapot.statusCode).toBe(400);
    expect(teapot.body).toContain('Bad request');
    const large = await app.inject({ method: 'GET', url: '/api/v1/gone' });
    expect(large.statusCode).toBe(413);
    expect(large.json()).toMatchObject({ type: 'urn:shortforge:problem:payload-too-large' });
    expect(JSON.stringify(lines)).not.toContain('teapot-probe');
    expect(teapot.body + large.body).not.toMatch(/teapot-probe|gone-probe/);
  });

  it('answers the same at LOG_LEVEL=debug as at info, and logs no message into a response', async () => {
    const answers: string[] = [];
    for (const level of ['info', 'debug'] as const) {
      const { logger } = captureLogger();
      logger.level = level;
      const { app } = await withRoutes({ logger });
      const response = await app.inject({ method: 'GET', url: '/boom' });
      answers.push(response.body.replace(/[0-9a-f-]{36}/, 'ID'));
      await app.close();
    }
    expect(answers[0]).toBe(answers[1]);
  });
});

describe('bad URLs', () => {
  it('answers /%zz with the generic 400 page, the headers and one log line', async () => {
    const { app, lines } = await build();
    const response = await app.inject({ method: 'GET', url: '/%zz' });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.body).toContain('<title>Bad request</title>');
    expect(response.body).not.toContain('%zz');
    const id = response.headers['x-request-id'];
    expect(id).toMatch(uuid);
    expect(response.body).toContain(id as string);
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      msg: 'request',
      requestId: id,
      method: 'GET',
      route: null,
      status: 400,
    });
    expect(JSON.stringify(lines)).not.toContain('zz');
  });

  it('answers /api/v1/%zz with Problem Details validation, the headers and one log line', async () => {
    const { app, lines } = await build();
    const response = await app.inject({ method: 'GET', url: '/api/v1/%zz' });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    const id = response.headers['x-request-id'];
    expect(response.json()).toMatchObject({
      type: 'urn:shortforge:problem:validation',
      status: 400,
      requestId: id,
    });
    expect(response.body).not.toContain('%zz');
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ msg: 'request', requestId: id, route: null, status: 400 });
  });

  it('sends no-store with the answer to a bad URL under /api/ and on the page elsewhere', async () => {
    const { app } = await build();
    const api = await app.inject({ method: 'GET', url: '/api/v1/%zz' });
    expect(api.headers['cache-control']).toBe('no-store');
    const page = await app.inject({ method: 'GET', url: '/%zz' });
    // The generic HTML error pages carry it too.
    expect(page.headers['cache-control']).toBe('no-store');
  });

  it('gives /admin/%zz the admin policy', async () => {
    const { app } = await build();
    const response = await app.inject({ method: 'GET', url: '/admin/%zz' });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});

describe('request log', () => {
  it('holds no address, user agent, cookie, authorization header, query string or URL', async () => {
    const { app, lines } = await build();
    await app.inject({
      method: 'GET',
      url: '/admin/links/some-long-path?probe=q1&token=secret-query',
      remoteAddress: '198.51.100.9',
      headers: {
        'user-agent': 'probe-agent/1.0',
        cookie: 'sid=probe-cookie',
        authorization: 'Bearer probe-token',
        'x-forwarded-for': '192.0.2.44',
      },
    });
    await app.inject({ method: 'GET', url: '/nope?probe=q1', remoteAddress: '198.51.100.9' });
    const requests = lines.filter((line) => line['msg'] === 'request');
    expect(requests).toHaveLength(2);
    for (const line of requests) {
      expect(Object.keys(line).sort()).toEqual(
        ['durationMs', 'level', 'method', 'msg', 'requestId', 'route', 'status', 'time'].sort(),
      );
    }
    const text = JSON.stringify(lines);
    for (const probe of [
      '198.51.100.9',
      '192.0.2.44',
      'probe-agent',
      'probe-cookie',
      'probe-token',
      'q1',
      'secret-query',
      'some-long-path',
    ]) {
      expect(text).not.toContain(probe);
    }
  });

  it('logs the route pattern of a matched route and null for an unmatched path', async () => {
    const { app, lines } = await build();
    app.get('/things/:id', () => 'ok');
    await app.inject({ method: 'GET', url: '/things/42' });
    await app.inject({ method: 'GET', url: '/unmatched' });
    const routes = lines.filter((line) => line['msg'] === 'request').map((line) => line['route']);
    expect(routes).toEqual(['/things/:id', null]);
  });
});

describe('host independence', () => {
  it('ignores Host and the forwarded host and protocol', async () => {
    const { app } = await build();
    const headers = {
      host: 'evil.example',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'http',
    };
    for (const url of ['/admin', '/api/v1/openapi.json', '/healthz', '/api/v1/nothing']) {
      const response = await app.inject({ method: 'GET', url, headers });
      if (url === '/api/v1/nothing') {
        expect(response.statusCode).toBe(404);
      } else {
        expect(response.statusCode).toBe(200);
      }
      if (url === '/api/v1/openapi.json') {
        const servers = response.json<{ servers: { url: string }[] }>().servers;
        expect(servers[0]?.url).toBe(`${testConfig().publicUrl}/api/v1`);
      }
      expect(JSON.stringify(response.headers)).not.toContain('evil.example');
      expect(response.body).not.toContain('evil.example');
    }
  });
});

describe('server options', () => {
  it('limits how long a request and a connection may take', async () => {
    const { app } = await build();
    await app.ready();
    expect(app.server.requestTimeout).toBe(30_000);
    expect(app.server.headersTimeout).toBe(30_000);
    expect(app.server.keepAliveTimeout).toBe(75_000);
    expect(app.server.timeout).toBe(60_000);
    expect(app.server.headersTimeout).toBeLessThanOrEqual(app.server.requestTimeout);
  });
});
