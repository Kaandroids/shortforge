import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { linkPageSchema, linkSchema } from '../../shared/links.js';
import { pagedResponseSchema } from '../../shared/pagination.js';
import {
  createdApiKeySchema,
  meSchema,
  apiKeySchema,
  userRefSchema,
  userSchema,
} from '../../shared/accounts.js';
import { setupDoneSchema, setupStatusSchema, siteSchema, aboutSchema } from '../../shared/site.js';
import { linkStatsSchema, overallStatsSchema, publicLinkStatsSchema } from '../../shared/stats.js';
import { createAccounts, createUser, hasUsers } from '../accounts/index.js';
import { buildApp } from '../app.js';
import { createLinks } from '../links/index.js';
import {
  createLogger,
  createSetupGate,
  prepareSetupToken,
  runMigrations,
  setLogger,
  siteFeature,
  type Config,
  type Db,
} from '../operations/index.js';
import { createRedirect } from '../redirect/index.js';
import { createStats } from '../stats/index.js';
import { bearerFor, createTestUser, fakePasswords, signIn } from './accounts.js';
import { captureLogger } from './capture-logger.js';
import { testConfig } from './config.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { fixtureCountries } from './stats.js';

// The contract sweep: one world, built as `compose.ts` builds the application, and one table with
// a success and an error request for every operation of the API. Two test files use it.

/** The address of every request of the sweep, and the one the proxy header names. */
export const SWEEP_ADDRESS = '203.0.113.9';
export const SWEEP_FORWARDED = '198.51.100.7';

/** What a request of the sweep sends, relative to `/api/v1`. */
export interface SweepRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  payload?: Record<string, unknown>;
  headers?: Record<string, string>;
  /** The `Cookie` header of another session than the shared one. */
  cookie?: string;
}

/** Who sends the request: a key, a signed-in session (with its Origin), or nobody. */
export type Sender = 'key' | 'session' | 'none';

export interface SweepCase {
  /** The credential that the operation needs: the document says the same (checked). */
  as: Sender;
  /** The world the case runs in; `setup` has no user and its setup token still open. */
  world?: 'setup';
  success: {
    status: number;
    request: (w: SweepWorld) => Promise<SweepRequest>;
    schema?: z.ZodType;
  };
  error: { status: number; request: (w: SweepWorld) => Promise<SweepRequest>; as?: Sender };
}

const page = <T extends z.ZodType>(item: T) => pagedResponseSchema(item);
const json = (path: string, method: SweepRequest['method'] = 'GET'): SweepRequest => ({
  method,
  path,
});

/** A link id that no link has. */
export const UNKNOWN_LINK_ID = 999_999_999;

const NO_CASE_PASSWORD = 'a password that is long enough';

/**
 * One entry per operation, keyed `"<METHOD> <OpenAPI path>"`. A test fails unless the keys equal
 * the operations of the generated document, so a route without its entry fails the suite.
 */
export const CASES: Readonly<Record<string, SweepCase>> = {
  'POST /links': {
    as: 'key',
    success: {
      status: 201,
      schema: linkSchema,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/links',
          payload: { url: `https://example.test/${w.token()}` },
        }),
    },
    error: {
      status: 400,
      request: () =>
        Promise.resolve({
          method: 'POST',
          path: '/links',
          payload: { url: 'ftp://example.test/f' },
        }),
    },
  },
  'GET /links': {
    as: 'key',
    success: {
      status: 200,
      schema: linkPageSchema,
      request: () => Promise.resolve(json('/links?sort=clicks&order=desc')),
    },
    error: { status: 400, request: () => Promise.resolve(json('/links?sort=rand')) },
  },
  'GET /links/{id}': {
    as: 'key',
    success: {
      status: 200,
      schema: linkSchema,
      request: (w) => Promise.resolve(json(`/links/${w.alpha.id}`)),
    },
    error: { status: 404, request: () => Promise.resolve(json(`/links/${UNKNOWN_LINK_ID}`)) },
  },
  'PATCH /links/{id}': {
    as: 'key',
    success: {
      status: 200,
      schema: linkSchema,
      request: (w) =>
        Promise.resolve({
          method: 'PATCH',
          path: `/links/${w.beta.id}`,
          payload: { title: 'A new title' },
        }),
    },
    error: {
      status: 409,
      request: (w) =>
        Promise.resolve({
          method: 'PATCH',
          path: `/links/${w.beta.id}`,
          payload: { keyword: w.alpha.keyword },
        }),
    },
  },
  'DELETE /links/{id}': {
    as: 'key',
    success: {
      status: 204,
      request: async (w) => json(`/links/${(await w.newLink()).id}`, 'DELETE'),
    },
    error: {
      status: 404,
      request: () => Promise.resolve(json(`/links/${UNKNOWN_LINK_ID}`, 'DELETE')),
    },
  },
  'GET /links/expand': {
    as: 'key',
    success: {
      status: 200,
      schema: linkSchema,
      request: (w) => Promise.resolve(json(`/links/expand?keyword=${w.alpha.keyword}`)),
    },
    error: {
      status: 400,
      request: () =>
        Promise.resolve(json('/links/expand?shortUrl=https%3A%2F%2Fother.example%2Fabc')),
    },
  },
  'GET /links/{id}/stats': {
    as: 'key',
    success: {
      status: 200,
      schema: linkStatsSchema,
      request: (w) => Promise.resolve(json(`/links/${w.alpha.id}/stats`)),
    },
    error: { status: 404, request: () => Promise.resolve(json(`/links/${UNKNOWN_LINK_ID}/stats`)) },
  },
  'GET /stats': {
    as: 'key',
    success: {
      status: 200,
      schema: overallStatsSchema,
      request: () => Promise.resolve(json('/stats')),
    },
    error: { status: 400, request: () => Promise.resolve(json('/stats?granularity=hour')) },
  },
  'GET /public/stats/{keyword}': {
    as: 'none',
    success: {
      status: 200,
      schema: publicLinkStatsSchema,
      request: (w) => Promise.resolve(json(`/public/stats/${w.alpha.keyword}`)),
    },
    error: { status: 404, request: () => Promise.resolve(json('/public/stats/no-such-keyword')) },
  },
  'POST /session': {
    as: 'none',
    success: {
      status: 201,
      schema: userRefSchema,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/session',
          payload: { username: w.spare.username, password: w.spare.password },
        }),
    },
    error: {
      status: 400,
      request: () =>
        Promise.resolve({ method: 'POST', path: '/session', payload: { username: 'x' } }),
    },
  },
  'DELETE /session': {
    as: 'session',
    success: {
      status: 204,
      request: async (w) => ({ ...json('/session', 'DELETE'), cookie: await w.freshSession() }),
    },
    error: { status: 401, as: 'none', request: () => Promise.resolve(json('/session', 'DELETE')) },
  },
  'GET /me': {
    as: 'session',
    success: { status: 200, schema: meSchema, request: () => Promise.resolve(json('/me')) },
    error: { status: 401, as: 'none', request: () => Promise.resolve(json('/me')) },
  },
  'PATCH /me/password': {
    as: 'session',
    success: {
      status: 204,
      request: async (w) => ({
        method: 'PATCH',
        path: '/me/password',
        payload: { currentPassword: w.changer.password, newPassword: NO_CASE_PASSWORD },
        cookie: await w.changerSession(),
      }),
    },
    error: {
      status: 400,
      request: (w) =>
        Promise.resolve({
          method: 'PATCH',
          path: '/me/password',
          payload: { currentPassword: w.owner.password, newPassword: 'short' },
        }),
    },
  },
  'GET /me/api-keys': {
    as: 'key',
    success: {
      status: 200,
      schema: z.object({ items: z.array(apiKeySchema) }),
      request: () => Promise.resolve(json('/me/api-keys')),
    },
    error: { status: 401, as: 'none', request: () => Promise.resolve(json('/me/api-keys')) },
  },
  'POST /me/api-keys': {
    as: 'session',
    success: {
      status: 201,
      schema: createdApiKeySchema,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/me/api-keys',
          payload: { name: `key ${w.token()}`, currentPassword: w.owner.password },
        }),
    },
    error: {
      status: 403,
      as: 'key',
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/me/api-keys',
          payload: { name: 'by a key', currentPassword: w.owner.password },
        }),
    },
  },
  'DELETE /me/api-keys/{id}': {
    as: 'session',
    success: {
      status: 204,
      request: async (w) => json(`/me/api-keys/${await w.newKeyId()}`, 'DELETE'),
    },
    error: {
      status: 404,
      request: () => Promise.resolve(json(`/me/api-keys/${randomUUID()}`, 'DELETE')),
    },
  },
  'GET /users': {
    as: 'key',
    success: {
      status: 200,
      schema: page(userSchema),
      request: () => Promise.resolve(json('/users')),
    },
    error: { status: 401, as: 'none', request: () => Promise.resolve(json('/users')) },
  },
  'POST /users': {
    as: 'session',
    success: {
      status: 201,
      schema: userSchema,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/users',
          payload: {
            username: `new-${w.token()}`,
            password: NO_CASE_PASSWORD,
            currentPassword: w.owner.password,
          },
        }),
    },
    error: {
      status: 409,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/users',
          payload: {
            username: w.owner.username,
            password: NO_CASE_PASSWORD,
            currentPassword: w.owner.password,
          },
        }),
    },
  },
  'DELETE /users/{id}': {
    as: 'session',
    success: {
      status: 204,
      request: async (w) => ({
        method: 'DELETE',
        path: `/users/${(await w.newUser()).id}`,
        payload: { currentPassword: w.owner.password },
      }),
    },
    error: {
      status: 409,
      request: (w) =>
        Promise.resolve({
          method: 'DELETE',
          path: `/users/${w.owner.id}`,
          payload: { currentPassword: w.owner.password },
        }),
    },
  },
  'POST /users/{id}/password': {
    as: 'session',
    success: {
      status: 204,
      request: async (w) => ({
        method: 'POST',
        path: `/users/${(await w.newUser()).id}/password`,
        payload: { password: NO_CASE_PASSWORD, currentPassword: w.owner.password },
      }),
    },
    error: {
      status: 404,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: `/users/${randomUUID()}/password`,
          payload: { password: NO_CASE_PASSWORD, currentPassword: w.owner.password },
        }),
    },
  },
  'GET /setup': {
    as: 'none',
    world: 'setup',
    success: {
      status: 200,
      schema: setupStatusSchema,
      request: () => Promise.resolve(json('/setup')),
    },
    error: { status: 400, request: () => Promise.resolve(json('/setup?format=xml')) },
  },
  'POST /setup': {
    as: 'none',
    world: 'setup',
    success: {
      status: 201,
      schema: setupDoneSchema,
      request: (w) =>
        Promise.resolve({
          method: 'POST',
          path: '/setup',
          payload: {
            token: w.setupToken,
            siteName: 'The sweep',
            username: 'first',
            password: NO_CASE_PASSWORD,
          },
        }),
    },
    error: {
      status: 400,
      request: () =>
        Promise.resolve({
          method: 'POST',
          path: '/setup',
          payload: {
            token: 'x'.repeat(201),
            siteName: 'The sweep',
            username: 'first',
            password: NO_CASE_PASSWORD,
          },
        }),
    },
  },
  'GET /site': {
    as: 'none',
    success: { status: 200, schema: siteSchema, request: () => Promise.resolve(json('/site')) },
    error: { status: 400, request: () => Promise.resolve(json('/site?unknown=1')) },
  },
  'PATCH /site': {
    as: 'session',
    success: {
      status: 200,
      schema: siteSchema,
      request: () =>
        Promise.resolve({ method: 'PATCH', path: '/site', payload: { siteName: 'Sweep' } }),
    },
    error: {
      status: 400,
      request: () => Promise.resolve({ method: 'PATCH', path: '/site', payload: { siteName: '' } }),
    },
  },
  'GET /about': {
    as: 'session',
    success: { status: 200, schema: aboutSchema, request: () => Promise.resolve(json('/about')) },
    error: { status: 403, as: 'key', request: () => Promise.resolve(json('/about')) },
  },
  'GET /openapi.json': {
    as: 'none',
    success: {
      status: 200,
      schema: z.looseObject({ openapi: z.literal('3.1.0') }),
      request: () => Promise.resolve(json('/openapi.json')),
    },
    error: { status: 400, request: () => Promise.resolve(json('/openapi.json?format=xml')) },
  },
};

interface Person {
  id: string;
  username: string;
  password: string;
}

interface LinkRef {
  id: number;
  keyword: string;
}

/**
 * The application as `compose.ts` builds it (accounts with fake passwords, links without title
 * fetch, statistics with the fixture countries, redirect, site) on a fresh database.
 */
export class SweepWorld {
  app!: FastifyInstance;
  db!: Db;
  config!: Config;
  testDb!: TestDatabase;
  lines: Record<string, unknown>[] = [];
  /** The signed-in user of the shared session and key. */
  owner!: Person;
  /** A user who signs in through `POST /session`. */
  spare!: Person;
  /** A user whose password `PATCH /me/password` changes. */
  changer!: Person;
  alpha!: LinkRef;
  beta!: LinkRef;
  /** The setup token of the `setup` world; empty in the main one. */
  setupToken = '';
  private cookie = '';
  private key = '';
  private changerCookie?: string;

  /** Every answer that `send` has given, for the scans of the absence tests. */
  answers: LightMyRequestResponse[] = [];

  static async create(
    mode: 'main' | 'setup',
    env: Record<string, string> = {},
  ): Promise<SweepWorld> {
    const w = new SweepWorld();
    await w.build(mode, env);
    return w;
  }

  private async build(mode: 'main' | 'setup', env: Record<string, string>): Promise<void> {
    this.testDb = await createTestDatabase();
    this.db = this.testDb.database.db;
    const captured = captureLogger();
    this.lines = captured.lines;
    setLogger(captured.logger);
    await runMigrations(this.testDb.database.pool, { log: captureLogger().logger });
    // The injector's address is trusted, so the forwarded address is the client's.
    this.config = testConfig({ TRUST_PROXY: `${SWEEP_ADDRESS}/32`, ...env });
    const passwords = fakePasswords();
    const { db, config } = this;
    const accounts = createAccounts({ db, config, passwords });
    const links = createLinks({ db, config, fetchTitle: () => Promise.resolve(null) });
    const stats = createStats({ db, config, log: captured.logger, countries: fixtureCountries() });
    const redirect = createRedirect({ db, config, clicks: stats, log: captured.logger });
    const setup = createSetupGate({ db, hasUsers });
    if (mode === 'setup') {
      const written: string[] = [];
      const logger = createLogger('fatal', { write: (chunk: string) => written.push(chunk) });
      await prepareSetupToken({ db, hasUsers, logger });
      this.setupToken = (JSON.parse(written[0] ?? '{}') as { token: string }).token;
    }
    this.app = await buildApp({
      config,
      logger: captured.logger,
      database: this.testDb.database,
      version: '1.2.3',
      authenticate: accounts.authenticate,
      features: [
        accounts.feature,
        links.feature,
        stats.feature,
        siteFeature({
          db,
          config,
          setup,
          createUser: (database, input, ctx) => createUser(database, input, ctx, passwords),
          version: '1.2.3',
        }),
      ],
      setupRequired: setup.required,
      redirect,
    });
    await this.app.ready();
    if (mode === 'setup') return;

    this.owner = await createTestUser(db, { passwords });
    this.spare = await createTestUser(db, { passwords });
    this.changer = await createTestUser(db, { passwords });
    this.cookie = await signIn(this.app, this.owner.username, this.owner.password);
    this.key = (await bearerFor(db, this.owner.id, 'the sweep')).authorization;
    const actor = { id: this.owner.id, username: this.owner.username };
    const made = async (keyword: string) => {
      const created = await links.createLink(
        { url: `https://example.test/${keyword}`, keyword },
        { actor },
      );
      return { id: created.link.id, keyword };
    };
    this.alpha = await made('alpha');
    this.beta = await made('beta');
    for (let n = 0; n < 3; n++) {
      await stats.recordClick(
        this.alpha.id,
        {
          country: 'DE',
          referrerHost: 'news.example',
          browser: 'Firefox',
          os: 'Linux',
          device: 'desktop',
        },
        { occurredAt: new Date() },
      );
    }
    await stats.recordClick(
      this.beta.id,
      { country: null, referrerHost: null, browser: null, os: null, device: null },
      { occurredAt: new Date() },
    );
  }

  async close(): Promise<void> {
    await this.app.close();
    await this.testDb.drop();
  }

  /** A random lower-case token for unique keywords, URLs and names. */
  token(): string {
    return randomBytes(5).toString('hex');
  }

  async newLink(): Promise<LinkRef> {
    const keyword = `l${this.token()}`;
    const response = await this.send('key', {
      method: 'POST',
      path: '/links',
      payload: { url: `https://example.test/${keyword}`, keyword },
    });
    return { id: response.json<{ id: number }>().id, keyword };
  }

  async newKeyId(): Promise<string> {
    const response = await this.send('session', {
      method: 'POST',
      path: '/me/api-keys',
      payload: { name: `key ${this.token()}`, currentPassword: this.owner.password },
    });
    return response.json<{ id: string }>().id;
  }

  async newUser(): Promise<Person> {
    return createTestUser(this.db, { passwords: fakePasswords() });
  }

  /** A second session of the owner, for the cases that end one. */
  async freshSession(): Promise<string> {
    return signIn(this.app, this.owner.username, this.owner.password);
  }

  async changerSession(): Promise<string> {
    this.changerCookie ??= await signIn(this.app, this.changer.username, this.changer.password);
    return this.changerCookie;
  }

  /** The credential headers of a sender. A session carries the Origin its changes need. */
  headersOf(sender: Sender, cookie = this.cookie): Record<string, string> {
    if (sender === 'key') return { authorization: this.key };
    if (sender === 'session') return { cookie, origin: this.config.publicUrl };
    return {};
  }

  /** Sends a request as the sweep does: from one address, behind one forwarded address. */
  send(
    sender: Sender,
    request: SweepRequest,
    extra: { cookie?: string; method?: string; path?: string } = {},
  ): Promise<LightMyRequestResponse> {
    const hasBody = request.payload !== undefined;
    return this.app
      .inject({
        method: (extra.method ?? request.method) as 'GET',
        url: `/api/v1${extra.path ?? request.path}`,
        remoteAddress: SWEEP_ADDRESS,
        headers: {
          ...this.headersOf(sender, extra.cookie ?? request.cookie),
          'x-forwarded-for': SWEEP_FORWARDED,
          ...request.headers,
        },
        ...(hasBody ? { payload: request.payload } : {}),
      })
      .then((answer) => {
        this.answers.push(answer);
        return answer;
      });
  }
}

/** The two requests of a case, sent in the world that the case belongs to. */
export async function runCase(
  worlds: { main: SweepWorld; setup: SweepWorld },
  sweepCase: SweepCase,
): Promise<{ success: LightMyRequestResponse; error: LightMyRequestResponse; world: SweepWorld }> {
  const world = sweepCase.world === 'setup' ? worlds.setup : worlds.main;
  const success = await world.send(sweepCase.as, await sweepCase.success.request(world));
  const error = await world.send(
    sweepCase.error.as ?? sweepCase.as,
    await sweepCase.error.request(world),
  );
  return { success, error, world };
}
