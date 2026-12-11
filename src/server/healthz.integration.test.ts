import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readVersion } from './operations/index.js';
import { buildTestApp } from './test/app.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

describe.skipIf(skipWithoutDatabase)('GET /healthz against PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it('reports the database as ok, with the version and the resolved client address', async () => {
    const { app } = await buildTestApp({ version: readVersion(), database: testDb.database });
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      remoteAddress: '203.0.113.7',
    });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      status: 'ok',
      version: readVersion(),
      database: 'ok',
      clientAddress: '203.0.113.7',
      viaTrustedProxy: false,
    });
  });

  it('answers 503 within 2 seconds when the database is not reachable', async () => {
    // Nothing listens on port 1 of this machine.
    const { createDatabase } = await import('./operations/index.js');
    const unreachable = createDatabase('postgres://127.0.0.1:1/unreachable');
    const { app } = await buildTestApp({ database: unreachable });
    const started = Date.now();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    await app.close();
    await unreachable.close();
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ status: 'unavailable', database: 'unreachable' });
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it('answers 503 within 2 seconds when the database does not answer a query', async () => {
    // A server that accepts the connection and never speaks.
    const { createServer } = await import('node:net');
    const { createDatabase } = await import('./operations/index.js');
    const sockets = new Set<import('node:net').Socket>();
    const silent = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const hanging = createDatabase(`postgres://127.0.0.1:${port}/hanging`);
    const { app } = await buildTestApp({ database: hanging });
    const started = Date.now();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    const elapsed = Date.now() - started;
    await app.close();
    hanging.pool.on('error', () => undefined);
    await hanging.close().catch(() => undefined);
    for (const socket of sockets) socket.destroy();
    silent.close();
    expect(response.statusCode).toBe(503);
    expect(elapsed).toBeLessThan(2600);
  });

  it('runs one check for ten concurrent calls', async () => {
    let checks = 0;
    const counted = {
      check: async (timeoutMs?: number) => {
        checks++;
        await testDb.database.check(timeoutMs);
      },
    };
    const { app } = await buildTestApp({ database: counted });
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => app.inject({ method: 'GET', url: '/healthz' })),
    );
    await app.close();
    expect(responses.map((response) => response.statusCode)).toEqual(Array<number>(10).fill(200));
    expect(checks).toBe(1);
  });
});
