import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildTestApp } from './test/app.js';

// Parts of the answer are made to fail on demand, to prove that a failing error handler still
// leaks nothing: no message, path, query string or client address.
const failing = vi.hoisted(() => ({ address: false, page: false }));

vi.mock('./operations/http/address.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./operations/http/address.js')>();
  return {
    ...original,
    normaliseAddress: (ip: string | undefined) => {
      if (failing.address) throw new Error('address-probe');
      return original.normaliseAddress(ip);
    },
  };
});
vi.mock('./operations/http/error-page.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./operations/http/error-page.js')>();
  return {
    ...original,
    renderErrorPage: (status: number, id: string) => {
      if (failing.page) throw new Error('render-probe');
      return original.renderErrorPage(status, id);
    },
  };
});

let app: FastifyInstance | undefined;

afterEach(async () => {
  failing.address = false;
  failing.page = false;
  await app?.close();
});

describe('/healthz failing unexpectedly', () => {
  it('answers Problem Details 500 with the request id and no message', async () => {
    failing.address = true;
    const built = await buildTestApp();
    app = built.app;
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(response.json()).toMatchObject({
      type: 'urn:shortforge:problem:server-error',
      requestId: response.headers['x-request-id'],
    });
    expect(response.body).not.toContain('address-probe');
    expect(response.headers['content-security-policy']).toBeDefined();
  });
});

describe('a catch-all that throws', () => {
  it('answers a fixed text and leaves no address, query string or message in the logs', async () => {
    failing.page = true;
    const built = await buildTestApp();
    app = built.app;
    const response = await app.inject({
      method: 'GET',
      url: '/nope?probe=q1',
      remoteAddress: '198.51.100.9',
      headers: { 'user-agent': 'probe-agent', cookie: 'sid=probe-cookie' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).toBe('Internal Server Error');
    expect(response.headers['x-request-id']).toBeDefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const text = JSON.stringify(built.lines);
    expect(built.lines.filter((line) => line['msg'] === 'error handler failed')).toHaveLength(1);
    expect(built.lines.filter((line) => line['msg'] === 'request')).toHaveLength(1);
    for (const probe of ['198.51.100.9', 'probe=q1', 'probe-agent', 'probe-cookie']) {
      expect(text).not.toContain(probe);
    }
  });
});
