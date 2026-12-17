import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { problem } from '../shared/problem.js';
import type { Redirect } from './redirect/index.js';
import { buildTestApp } from './test/app.js';

const stub = {
  pages: {
    notFound: () => '<p>stub not found</p>',
    unavailable: (id: string) => `<p>stub unavailable ${id}</p>`,
  },
  handlePublicPath: () => Promise.reject(new Error('boom')),
  registerRoutes: () => undefined,
} as unknown as Redirect;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
});

async function build(redirect: Redirect | null = stub): Promise<FastifyInstance> {
  const built = await buildTestApp(redirect === null ? {} : { redirect });
  app = built.app;
  return built.app;
}

describe('operations with the pages of a module', () => {
  it('renders every HTML 404 with the given page and no-store, and keeps Problems under /api/', async () => {
    const instance = await build({ ...stub, handlePublicPath: undefined } as unknown as Redirect);
    for (const request of [
      { method: 'POST', url: '/anything' },
      { method: 'GET', url: '/api/../x' },
    ] as const) {
      const response = await instance.inject(request);
      expect(response.statusCode).toBe(404);
      expect(response.body).toBe('<p>stub not found</p>');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    const api = await instance.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  it('answers a malformed percent-encoding outside /api/ with the 404 page and leaves /api/ alone', async () => {
    const instance = await build();
    for (const url of ['/%zz', '/admin/%zz', '/abc%']) {
      const response = await instance.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).toBe('<p>stub not found</p>');
      expect(response.headers['cache-control'], url).toBe('no-store');
      expect(response.headers['x-request-id'], url).toBeDefined();
      expect(response.headers['content-security-policy'], url).toContain("default-src 'self'");
    }
    const api = await instance.inject({ method: 'GET', url: '/api/v1/%zz' });
    expect(api.statusCode).toBe(400);
    expect(api.headers['content-type']).toMatch(/^application\/problem\+json/);
  });

  it('renders an HTML 503 with the given page and the request id, and a plain error with the 500 page', async () => {
    const instance = await build({
      ...stub,
      handlePublicPath: (request: { url: string }) =>
        request.url === '/plain'
          ? Promise.reject(new Error('boom'))
          : Promise.reject(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })),
    });
    const refused = await instance.inject({ method: 'GET', url: '/down' });
    expect(refused.statusCode).toBe(503);
    expect(refused.body).toBe(
      `<p>stub unavailable ${refused.headers['x-request-id'] as string}</p>`,
    );
    expect(refused.headers['cache-control']).toBe('no-store');
    const plain = await instance.inject({ method: 'GET', url: '/plain' });
    expect(plain.statusCode).toBe(500);
    expect(plain.body).toContain('Something went wrong');
    expect(plain.body).not.toContain('stub');
    expect(plain.headers['cache-control']).toBe('no-store');
  });

  it('renders the pages for errors thrown by a route or a hook outside /api/', async () => {
    const instance = await build();
    instance.get('/route-down', () => {
      throw problem.unavailable();
    });
    instance.get('/route-refused', () => {
      throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' });
    });
    instance.get('/route-missing', () => {
      throw problem.notFound();
    });
    instance.addHook('onRequest', (request, _reply, done) => {
      if (request.url === '/hook-down') throw problem.unavailable();
      if (request.url === '/hook-missing') throw problem.notFound();
      done();
    });
    for (const url of ['/route-down', '/route-refused', '/hook-down']) {
      const response = await instance.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(503);
      expect(response.body, url).toBe(
        `<p>stub unavailable ${response.headers['x-request-id'] as string}</p>`,
      );
      expect(response.headers['cache-control'], url).toBe('no-store');
    }
    for (const url of ['/route-missing', '/hook-missing']) {
      const response = await instance.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).toBe('<p>stub not found</p>');
      expect(response.headers['cache-control'], url).toBe('no-store');
    }
  });

  it('keeps the generic pages when no pages are given', async () => {
    const instance = await build(null);
    const response = await instance.inject({ method: 'GET', url: '/%zz' });
    expect(response.statusCode).toBe(400);
    const missing = await instance.inject({ method: 'GET', url: '/nope' });
    expect(missing.body).toContain('Page not found');
  });
});
