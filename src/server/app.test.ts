import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
});

describe('GET /healthz', () => {
  it('answers 200 when the database check passes', async () => {
    app = await buildApp({
      version: '1.2.3',
      checkDatabase: () => Promise.resolve(),
      logLevel: 'silent',
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', version: '1.2.3', database: 'ok' });
  });

  it('answers 503 when the database check fails', async () => {
    app = await buildApp({
      version: '1.2.3',
      checkDatabase: () => Promise.reject(new Error('down')),
      logLevel: 'silent',
    });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ database: 'unavailable' });
  });
});
