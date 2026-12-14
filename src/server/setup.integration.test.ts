import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { problemSchema } from '../shared/problem.js';
import { setupDoneSchema, setupStatusSchema } from '../shared/site.js';
import { createAccounts, createUser, hasUsers, findUserByUsername } from './accounts/index.js';
import {
  createLogger,
  createSetupGate,
  getSetting,
  prepareSetupToken,
  runMigrations,
  setLogger,
  setSetting,
  siteFeature,
  type Config,
  type Db,
  type Logger,
} from './operations/index.js';
import { ORIGIN, fakePasswords } from './test/accounts.js';
import { buildTestApp } from './test/app.js';
import { captureLogger } from './test/capture-logger.js';
import { testConfig } from './test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

// Distinctive values: none may appear in any log line, except the token on its own line.
const probePassword = 'probe-setup-password-8e1f03a9';
const wrongToken = 'probe-wrong-token-77c2d4b1';

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

describe.skipIf(skipWithoutDatabase)('first-run setup against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let webRoot: string;
  let log: ReturnType<typeof captureLogger>;
  const passwords = fakePasswords();
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    webRoot = mkdtempSync(join(tmpdir(), 'sf-setup-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>app</title>');
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    rmSync(webRoot, { recursive: true, force: true });
    await testDb.drop();
  });
  beforeEach(async () => {
    log = captureLogger();
    setLogger(log.logger);
    await db.execute(sql`DELETE FROM users`);
    await db.execute(sql`DELETE FROM settings`);
  });
  afterEach(() => {
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain(wrongToken);
    expect(text).not.toContain('$argon2id$');
  });

  /** Makes the token as startup step 4 does and returns it. */
  async function makeToken(): Promise<string> {
    const lines: string[] = [];
    const logger = createLogger('fatal', { write: (chunk: string) => lines.push(chunk) });
    await prepareSetupToken({ db, hasUsers, logger });
    const line = JSON.parse(lines[0] ?? '{}') as { token: string };
    return line.token;
  }

  async function appFor(config: Config = testConfig()): Promise<FastifyInstance> {
    const setup = createSetupGate({ db, hasUsers });
    const accounts = createAccounts({ db, config, passwords });
    const { app } = await buildTestApp({
      config,
      webRoot,
      authenticate: accounts.authenticate,
      features: [
        accounts.feature,
        siteFeature({
          db,
          config,
          setup,
          createUser: (database, input, ctx) => createUser(database, input, ctx, passwords),
        }),
      ],
      setupRequired: setup.required,
    });
    await app.ready();
    apps.push(app);
    return app;
  }

  const body = (token: string | undefined, over: Record<string, unknown> = {}) => ({
    ...(token === undefined ? {} : { token }),
    siteName: 'My links',
    username: 'Alice',
    password: probePassword,
    ...over,
  });

  const post = (app: FastifyInstance, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/setup', payload: payload as object, headers });

  describe('startup step 4: the token', () => {
    it('logs a token at info whatever LOG_LEVEL says and stores only its hash', async () => {
      const lines: Record<string, unknown>[] = [];
      const logger: Logger = createLogger('fatal', {
        write: (chunk: string) => lines.push(JSON.parse(chunk) as Record<string, unknown>),
      });
      await prepareSetupToken({ db, hasUsers, logger });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: 30,
        event: 'setup.token',
        msg: 'setup token: open /admin/setup and enter it',
      });
      const token = lines[0]?.['token'] as string;
      expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const stored = await getSetting(db, 'setup_token_hash');
      expect(stored).toBe(sha256Hex(token));
      expect(JSON.stringify(await db.execute(sql`SELECT * FROM settings`))).not.toContain(token);
    });

    it('replaces the token at every start', async () => {
      const first = await makeToken();
      const hashOfFirst = await getSetting(db, 'setup_token_hash');
      const second = await makeToken();
      expect(second).not.toBe(first);
      expect(await getSetting(db, 'setup_token_hash')).toBe(sha256Hex(second));
      expect(await getSetting(db, 'setup_token_hash')).not.toBe(hashOfFirst);
    });

    it('with a user makes no token, writes no line and deletes a stale hash', async () => {
      await setSetting(db, 'setup_token_hash', sha256Hex('stale'));
      await createUser(
        db,
        { username: 'bob', password: probePassword },
        { actor: null },
        passwords,
      );
      const lines: string[] = [];
      const logger = createLogger('trace', { write: (chunk: string) => lines.push(chunk) });
      await prepareSetupToken({ db, hasUsers, logger });
      expect(lines).toEqual([]);
      expect(await getSetting(db, 'setup_token_hash')).toBeUndefined();
    });
  });

  describe('GET /setup and POST /setup', () => {
    it('creates the first user, stores the name, deletes the hash and does not sign in', async () => {
      const token = await makeToken();
      const app = await appFor();
      const status = await app.inject({ method: 'GET', url: '/api/v1/setup' });
      expect(setupStatusSchema.parse(status.json())).toEqual({ required: true });

      const response = await post(app, body(token), { origin: ORIGIN });
      expect(response.statusCode).toBe(201);
      expect(setupDoneSchema.parse(response.json())).toEqual({ username: 'alice' });
      expect(response.headers['set-cookie']).toBeUndefined();

      expect(await findUserByUsername(db, 'alice')).toBeDefined();
      // Setup creates the first user and nothing else: no link, no example data
      const linkRows = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM links`);
      expect(Number(linkRows.rows[0]?.n)).toBe(0);
      expect(await getSetting(db, 'site_name')).toBe('My links');
      expect(await getSetting(db, 'setup_token_hash')).toBeUndefined();
      const completed = log.lines.find((line) => line['event'] === 'setup.completed');
      expect(completed).toMatchObject({ actorUsername: 'alice' });
      expect(log.lines.some((line) => line['event'] === 'user.created')).toBe(true);
      // The hash is gone, so a repeat of the token finds setup closed.
      const again = await app.inject({ method: 'GET', url: '/api/v1/setup' });
      expect(setupStatusSchema.parse(again.json())).toEqual({ required: false });
      const site = await app.inject({ method: 'GET', url: '/api/v1/site' });
      expect(site.json<{ siteName: string }>().siteName).toBe('My links');
    });

    it('answers 404 once a user exists, even for the right token, and GET says false', async () => {
      const token = await makeToken();
      const app = await appFor();
      expect((await post(app, body(token))).statusCode).toBe(201);
      const second = await post(app, body(token, { username: 'carol' }));
      expect(second.statusCode).toBe(404);
      expect(problemSchema.parse(second.json()).status).toBe(404);
      expect(await findUserByUsername(db, 'carol')).toBeUndefined();
    });

    it('gives the same 403 for a wrong token, a missing token, an empty token and a missing hash', async () => {
      const token = await makeToken();
      const app = await appFor();
      const answers = [
        await post(app, body(wrongToken)),
        await post(app, body(undefined)),
        await post(app, body('')),
        await post(app, body(token.slice(0, -1))),
      ];
      await db.execute(sql`DELETE FROM settings WHERE key = 'setup_token_hash'`);
      answers.push(await post(app, body(token)));
      const shape = answers.map((response) => {
        const problem = problemSchema.parse(response.json());
        return {
          status: response.statusCode,
          type: problem.type,
          title: problem.title,
          detail: problem.detail,
        };
      });
      for (const one of shape) {
        expect(one).toEqual({
          status: 403,
          type: 'urn:shortforge:problem:forbidden',
          title: 'Setup token invalid',
          detail: 'Use the token from the server log, or restart the container to get a new one.',
        });
      }
      expect(await hasUsers(db)).toBe(false);
      expect(log.lines.filter((line) => line['event'] === 'setup.failed')).toHaveLength(5);
    });

    it.each([
      ['a bidi override', 'a\u202Eb'],
      ['a zero-width space', 'a\u200Bb'],
      ['a control character', 'a\u0007b'],
      ['a line separator', 'a\u2028b'],
    ])('answers 400 for a site name with %s', async (_label, siteName) => {
      const token = await makeToken();
      const app = await appFor();
      const response = await post(app, body(token, { siteName }));
      expect(response.statusCode).toBe(400);
      expect(problemSchema.parse(response.json()).errors?.map((error) => error.field)).toEqual([
        'body.siteName',
      ]);
    });

    it('answers 400 with the field list, and a failed attempt keeps the token usable', async () => {
      const token = await makeToken();
      const app = await appFor();
      const both = await post(app, body(token, { siteName: '   ', username: 'al' }));
      expect(both.statusCode).toBe(400);
      expect(
        problemSchema
          .parse(both.json())
          .errors?.map((error) => error.field)
          .sort(),
      ).toEqual(['body.siteName', 'body.username']);

      const bad = await post(app, body(token, { siteName: '   ' }));
      expect(bad.statusCode).toBe(400);
      expect(problemSchema.parse(bad.json()).errors?.map((error) => error.field)).toEqual([
        'body.siteName',
      ]);

      const name = await post(app, body(token, { username: 'al' }));
      expect(name.statusCode).toBe(400);
      expect(problemSchema.parse(name.json()).errors?.map((error) => error.field)).toEqual([
        'body.username',
      ]);

      const weak = await post(app, body(token, { password: 'short' }));
      expect(weak.statusCode).toBe(400);
      expect(problemSchema.parse(weak.json()).errors?.map((error) => error.field)).toEqual([
        'body.password',
      ]);

      const extra = await post(app, body(token, { admin: true }));
      expect(extra.statusCode).toBe(400);
      expect(await hasUsers(db)).toBe(false);
      expect((await post(app, body(token))).statusCode).toBe(201);
    });

    it('makes one user for two parallel requests with the right token', async () => {
      const token = await makeToken();
      const app = await appFor();
      const answers = await Promise.all([
        post(app, body(token, { username: 'first-user' })),
        post(app, body(token, { username: 'second-user' })),
      ]);
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([201, 404]);
      const count = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM users`);
      expect(count.rows[0]?.n).toBe('1');
    });

    it('refuses a foreign Origin with 403 and accepts none or its own', async () => {
      const token = await makeToken();
      const app = await appFor();
      const foreign = await post(app, body(token), { origin: 'https://evil.example' });
      expect(foreign.statusCode).toBe(403);
      expect(problemSchema.parse(foreign.json()).title).toBe('Origin not allowed');
      expect(await hasUsers(db)).toBe(false);
      expect((await post(app, body(token))).statusCode).toBe(201);
    });

    it('limits POST to 10 per address in 15 minutes; the 11th is 429', async () => {
      const token = await makeToken();
      const app = await appFor();
      for (let i = 0; i < 10; i += 1) {
        expect((await post(app, body(wrongToken))).statusCode).toBe(403);
      }
      const eleventh = await post(app, body(token));
      expect(eleventh.statusCode).toBe(429);
      expect(eleventh.headers['retry-after']).toBeDefined();
      expect(await hasUsers(db)).toBe(false);
      // Another address has its own counter.
      const other = await app.inject({
        method: 'POST',
        url: '/api/v1/setup',
        payload: body(token),
        remoteAddress: '10.9.8.7',
      });
      expect(other.statusCode).toBe(201);
    });

    it('applies the public limit of 120 a minute to GET /setup and GET /site together', async () => {
      const app = await appFor();
      for (let i = 0; i < 60; i += 1) {
        expect((await app.inject({ method: 'GET', url: '/api/v1/setup' })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/api/v1/site' })).statusCode).toBe(200);
      }
      expect((await app.inject({ method: 'GET', url: '/api/v1/setup' })).statusCode).toBe(429);
      expect((await app.inject({ method: 'GET', url: '/api/v1/site' })).statusCode).toBe(429);
    });
  });

  describe('the redirect of /admin', () => {
    const redirected = ['/admin', '/admin/', '/admin/users', '/admin/%75sers', '/admin/a/b?x=1'];
    const left = [
      '/admin/setup',
      '/admin/setup/',
      '/admin/assets/x.js',
      '/admin/app.css',
      '/admin/%zz',
      '/',
      '/api/v1/site',
      '/api/v1/setup',
      '/healthz',
    ];

    it('sends every admin page to the setup screen while no user exists', async () => {
      const app = await appFor();
      for (const url of redirected) {
        for (const method of ['GET', 'HEAD'] as const) {
          const response = await app.inject({ method, url });
          expect(response.statusCode, `${method} ${url}`).toBe(302);
          expect(response.headers['location'], url).toBe('/admin/setup');
          expect(response.headers['cache-control'], url).toBe('no-store');
        }
      }
    });

    it('leaves the setup page, static files, other paths and other methods alone', async () => {
      const app = await appFor();
      for (const url of left) {
        if (url === '/') continue;
        const response = await app.inject({ method: 'GET', url });
        expect(response.headers['location'], url).not.toBe('/admin/setup');
        expect(response.statusCode, url).not.toBe(302);
      }
      const root = await app.inject({ method: 'GET', url: '/' });
      expect(root.headers['location']).toBe('/admin');
      expect((await app.inject({ method: 'GET', url: '/admin/setup' })).statusCode).toBe(200);
      const options = await app.inject({ method: 'OPTIONS', url: '/admin/users' });
      expect(options.statusCode).not.toBe(302);
      const posted = await app.inject({ method: 'POST', url: '/admin/users' });
      expect(posted.statusCode).not.toBe(302);
    });

    it('stops redirecting once a user exists and changes no state on a GET', async () => {
      const token = await makeToken();
      const app = await appFor();
      expect((await app.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(302);
      expect(await hasUsers(db)).toBe(false);
      expect(await getSetting(db, 'setup_token_hash')).toBe(sha256Hex(token));
      expect((await post(app, body(token))).statusCode).toBe(201);
      for (const url of ['/admin', '/admin/users']) {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode, url).toBe(200);
      }
    });
  });

  describe('the API document', () => {
    it('lists GET /setup, POST /setup and GET /site as public', async () => {
      const app = await appFor();
      const document = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json<{
        paths: Record<string, Record<string, { security?: unknown; responses: object }>>;
      }>();
      expect(document.paths['/setup']?.['get']?.security).toEqual([]);
      expect(document.paths['/setup']?.['post']?.security).toEqual([]);
      expect(Object.keys(document.paths['/setup']?.['post']?.responses ?? {})).toEqual(
        expect.arrayContaining(['201', '4XX']),
      );
      expect(document.paths['/site']?.['get']?.security).toEqual([]);
    });
  });
});
