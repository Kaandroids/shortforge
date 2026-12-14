import http from 'node:http';
import https from 'node:https';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemSchema } from '../shared/problem.js';
import { aboutSchema, siteSchema } from '../shared/site.js';
import { createAccounts, createApiKey } from './accounts/index.js';
import {
  createSetupGate,
  getSiteName,
  runMigrations,
  setLogger,
  siteFeature,
  type Db,
} from './operations/index.js';
import { buildTestApp } from './test/app.js';
import { createTestUser, fakePasswords, ORIGIN, signIn } from './test/accounts.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

const probePassword = 'probe-password-5d2e8b71';
const list = [
  { name: 'zod', version: '4.0.0', licence: 'MIT', url: 'https://zod.dev' },
  { name: 'fastify', version: '5.0.0', licence: 'MIT', url: 'https://fastify.dev' },
];

describe.skipIf(skipWithoutDatabase)('GET /about and PATCH /site against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let dir: string;
  let log: ReturnType<typeof captureLogger>;
  const passwords = fakePasswords();
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    dir = mkdtempSync(join(tmpdir(), 'sf-about-'));
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'index.html'), '<!doctype html><title>Shortforge</title>');
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    rmSync(dir, { recursive: true, force: true });
    await testDb.drop();
  });
  beforeEach(async () => {
    log = captureLogger();
    setLogger(log.logger);
    await db.execute(sql`DELETE FROM users`);
    await db.execute(sql`DELETE FROM settings`);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain('$argon2id$');
  });

  async function appWith(thirdParty: string | undefined): Promise<FastifyInstance> {
    let thirdPartyFile = new URL('file:///no/such/third-party.json');
    if (thirdParty !== undefined) {
      const file = join(dir, `list-${apps.length}.json`);
      writeFileSync(file, thirdParty);
      thirdPartyFile = new URL(`file://${file}`);
    }
    const config = testConfig();
    const accounts = createAccounts({ db, config, passwords });
    const { app } = await buildTestApp({
      config,
      webRoot: join(dir, 'web'),
      authenticate: accounts.authenticate,
      features: [
        accounts.feature,
        siteFeature({
          db,
          config,
          setup: createSetupGate({ db, hasUsers: () => Promise.resolve(true) }),
          createUser: () => Promise.reject(new Error('not used')),
          version: '9.8.7',
          thirdPartyFile,
        }),
      ],
    });
    await app.ready();
    apps.push(app);
    return app;
  }

  async function signedIn(app: FastifyInstance) {
    const user = await createTestUser(db, { password: probePassword, passwords });
    const cookie = await signIn(app, user.username, probePassword);
    return { user, headers: { cookie, origin: ORIGIN } };
  }

  describe('GET /about', () => {
    it('answers the version, the YOURLS credit and the list for a session', async () => {
      const app = await appWith(JSON.stringify(list));
      const { headers } = await signedIn(app);
      const response = await app.inject({ method: 'GET', url: '/api/v1/about', headers });
      expect(response.statusCode).toBe(200);
      expect(aboutSchema.parse(response.json())).toEqual({
        version: '9.8.7',
        yourls: { name: 'YOURLS', url: 'https://yourls.org', licence: 'MIT' },
        components: list,
      });
    });

    it('answers 401 without a session', async () => {
      const app = await appWith(undefined);
      const response = await app.inject({ method: 'GET', url: '/api/v1/about' });
      expect(response.statusCode).toBe(401);
      expect(problemSchema.parse(response.json()).status).toBe(401);
    });

    it('answers 403 for an API key', async () => {
      const app = await appWith(undefined);
      const user = await createTestUser(db, { passwords });
      const key = await createApiKey(db, { userId: user.id, name: 'k' }, { actor: user });
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/about',
        headers: { authorization: `Bearer ${key.key}` },
      });
      expect(response.statusCode).toBe(403);
    });

    it('gives an empty list for a missing file, without an error', async () => {
      const app = await appWith(undefined);
      const { headers } = await signedIn(app);
      const response = await app.inject({ method: 'GET', url: '/api/v1/about', headers });
      expect(aboutSchema.parse(response.json()).components).toEqual([]);
      expect(log.lines.filter((line) => line['level'] === 50)).toEqual([]);
    });

    it('gives an empty list for an invalid file and logs one error', async () => {
      const app = await appWith(JSON.stringify([{ name: 'x', version: '1' }]));
      const { headers } = await signedIn(app);
      for (let i = 0; i < 2; i++) {
        const response = await app.inject({ method: 'GET', url: '/api/v1/about', headers });
        expect(aboutSchema.parse(response.json()).components).toEqual([]);
      }
      expect(log.lines.filter((line) => line['level'] === 50)).toHaveLength(1);
    });

    it('makes no outbound call at startup or on the request', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const httpSpy = vi.spyOn(http, 'request');
      const httpsSpy = vi.spyOn(https, 'request');
      const app = await appWith(JSON.stringify(list));
      const { headers } = await signedIn(app);
      const response = await app.inject({ method: 'GET', url: '/api/v1/about', headers });
      expect(response.statusCode).toBe(200);
      for (const url of ['/admin', '/admin/about']) {
        const page = await app.inject({ method: 'GET', url });
        expect(page.statusCode).toBe(200);
        expect(page.headers['content-type']).toContain('text/html');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(httpSpy).not.toHaveBeenCalled();
      expect(httpsSpy).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /site', () => {
    const patch = (app: FastifyInstance, headers: Record<string, string>, payload: unknown) =>
      app.inject({ method: 'PATCH', url: '/api/v1/site', headers, payload: payload as object });

    it('changes the name, trimmed, and GET /site agrees', async () => {
      const app = await appWith(undefined);
      const { user, headers } = await signedIn(app);
      const response = await patch(app, headers, { siteName: '  My links  ' });
      expect(response.statusCode).toBe(200);
      expect(siteSchema.parse(response.json())).toMatchObject({ siteName: 'My links' });
      expect(await getSiteName(db)).toBe('My links');
      const read = await app.inject({ method: 'GET', url: '/api/v1/site' });
      expect(siteSchema.parse(read.json()).siteName).toBe('My links');
      const event = log.lines.find((line) => line['event'] === 'site.renamed');
      expect(event).toMatchObject({ actorId: user.id, actorUsername: user.username });
      expect(typeof event?.['requestId']).toBe('string');
      expect(JSON.stringify(log.lines)).not.toContain('My links');
    });

    it('accepts 1 and 64 characters', async () => {
      const app = await appWith(undefined);
      const { headers } = await signedIn(app);
      expect((await patch(app, headers, { siteName: 'a' })).statusCode).toBe(200);
      expect((await patch(app, headers, { siteName: 'b'.repeat(64) })).statusCode).toBe(200);
    });

    it.each([
      ['65 characters', { siteName: 'a'.repeat(65) }],
      ['blank after trimming', { siteName: '   ' }],
      ['empty', { siteName: '' }],
      ['not a string', { siteName: 5 }],
      ['missing', {}],
      ['an unknown field', { siteName: 'ok', other: 1 }],
      ['a bidi override', { siteName: 'a\u202Eb' }],
      ['a zero-width space', { siteName: 'a\u200Bb' }],
      ['a control character', { siteName: 'a\u0007b' }],
      ['a line separator', { siteName: 'a\u2028b' }],
    ])('answers 400 for %s and keeps the name', async (_label, payload) => {
      const app = await appWith(undefined);
      const { headers } = await signedIn(app);
      const response = await patch(app, headers, payload);
      expect(response.statusCode).toBe(400);
      expect(await getSiteName(db)).toBe('Shortforge');
    });

    it('names the field of a 400', async () => {
      const app = await appWith(undefined);
      const { headers } = await signedIn(app);
      const response = await patch(app, headers, { siteName: 'a'.repeat(65) });
      expect(problemSchema.parse(response.json()).errors).toEqual([
        { field: 'body.siteName', message: 'Use 1 to 64 characters' },
      ]);
    });

    it('answers 401 without a session', async () => {
      const app = await appWith(undefined);
      const response = await patch(app, { origin: ORIGIN }, { siteName: 'x' });
      expect(response.statusCode).toBe(401);
    });

    it('answers 403 for an API key', async () => {
      const app = await appWith(undefined);
      const user = await createTestUser(db, { passwords });
      const key = await createApiKey(db, { userId: user.id, name: 'k' }, { actor: user });
      const response = await patch(app, { authorization: `Bearer ${key.key}` }, { siteName: 'x' });
      expect(response.statusCode).toBe(403);
      expect(await getSiteName(db)).toBe('Shortforge');
    });

    it('answers 403 for a missing or foreign Origin', async () => {
      const app = await appWith(undefined);
      const { headers } = await signedIn(app);
      const none = await patch(app, { cookie: headers.cookie }, { siteName: 'x' });
      expect(none.statusCode).toBe(403);
      const foreign = await patch(
        app,
        { cookie: headers.cookie, origin: 'https://evil.example' },
        { siteName: 'x' },
      );
      expect(foreign.statusCode).toBe(403);
      expect(await getSiteName(db)).toBe('Shortforge');
    });
  });

  it('lists both routes in the OpenAPI document, session only', async () => {
    const app = await appWith(undefined);
    const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const { paths } = response.json<{
      paths: Record<string, Record<string, { security?: unknown }>>;
    }>();
    expect(paths['/about']?.['get']?.security).toEqual([{ cookieAuth: [] }]);
    expect(paths['/site']?.['patch']?.security).toEqual([{ cookieAuth: [] }]);
  });
});
