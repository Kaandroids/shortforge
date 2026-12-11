import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { buildApp } from './app.js';

const webRoot = mkdtempSync(join(tmpdir(), 'shortforge-web-'));
writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Shortforge</title>');
writeFileSync(join(webRoot, 'color-scheme.js'), 'document.documentElement.dataset.x = "1";');

afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
});

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
});

describe('GET /healthz', () => {
  it('answers 200 when the database check passes', async () => {
    app = await buildApp({
      version: '1.2.3',
      checkDatabase: () => Promise.resolve(),
      logger: pino({ level: 'silent' }),
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', version: '1.2.3', database: 'ok' });
  });

  it('answers 503 when the database check fails', async () => {
    app = await buildApp({
      version: '1.2.3',
      checkDatabase: () => Promise.reject(new Error('down')),
      logger: pino({ level: 'silent' }),
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ database: 'unavailable' });
  });
});

describe('admin app', () => {
  async function build(): Promise<FastifyInstance> {
    return buildApp({
      version: '1.2.3',
      checkDatabase: () => Promise.resolve(),
      webRoot,
      logger: pino({ level: 'silent' }),
    });
  }

  it('redirects / to /admin', async () => {
    app = await build();
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(302);
    expect(response.headers['location']).toBe('/admin');
  });

  it.each(['/admin', '/admin/', '/admin/some/route', '/admin/links/example.com'])(
    'serves the shell at GET %s',
    async (url) => {
      app = await build();
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.body).toContain('<title>Shortforge</title>');
    },
  );

  it('answers HEAD for a client-side route', async () => {
    app = await build();
    const response = await app.inject({ method: 'HEAD', url: '/admin/some/route' });
    expect(response.statusCode).toBe(200);
  });

  it('serves the colour-scheme script as JavaScript', async () => {
    app = await build();
    const response = await app.inject({ method: 'GET', url: '/admin/color-scheme.js' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('javascript');
  });

  it.each([
    '/admin/assets/missing.js',
    '/admin/assets/anything',
    '/admin/missing.png',
    '/admin/x/y.woff2',
  ])('answers 404 for the missing file %s', async (url) => {
    app = await build();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain('<title>');
  });

  it('answers 404 JSON for unknown paths', async () => {
    app = await build();
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'Not Found' });
  });
});
