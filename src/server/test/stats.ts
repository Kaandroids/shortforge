import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { createAccounts } from '../accounts/index.js';
import { buildApp } from '../app.js';
import { createLinks } from '../links/index.js';
import type { ApiFeature } from '../api/index.js';
import type { Config, Database, Db } from '../operations/index.js';
import { createRedirect, errorPages, type Redirect, type RedirectDeps } from '../redirect/index.js';
import {
  createStats,
  openCountryDb,
  type CountryLookup,
  type Stats,
  type StatsDeps,
} from '../stats/index.js';
import { fakePasswords } from './accounts.js';
import { captureLogger } from './capture-logger.js';
import { testConfig } from './config.js';
import type { LinksTestApp } from './links.js';
import { writeCountryFixture } from './mmdb.js';

/** A country lookup over the fixture file; the file is removed once it is in memory. */
export function fixtureCountries(): CountryLookup {
  const dir = mkdtempSync(join(tmpdir(), 'sf-country-'));
  try {
    const file = join(dir, 'country.mmdb');
    writeCountryFixture(file);
    return openCountryDb(pathToFileURL(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Reads every text column of every table of the public schema and fails if a cell, or a captured
 * log line, holds one of the `values` (for example the test address and user agent).
 */
export async function expectNoTrace(
  db: Db,
  lines: readonly Record<string, unknown>[],
  values: readonly string[],
): Promise<void> {
  const columns = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type IN ('text', 'character', 'character varying', 'jsonb', 'json')`);
  for (const { table_name: table, column_name: column } of columns.rows) {
    const cells = await db.execute<{ cell: string }>(
      sql`SELECT ${sql.identifier(column)}::text AS cell FROM ${sql.identifier(table)}
          WHERE ${sql.identifier(column)} IS NOT NULL`,
    );
    for (const { cell } of cells.rows) {
      for (const value of values) {
        expect(cell, `${table}.${column}`).not.toContain(value);
      }
    }
  }
  const log = JSON.stringify(lines);
  for (const value of values) expect(log).not.toContain(value);
}

export interface StatsTestApp extends LinksTestApp {
  stats: Stats;
  redirect: Redirect;
}

export interface StatsAppDeps {
  /** Overrides of the redirect module's seams. */
  redirect?: Partial<Omit<RedirectDeps, 'db' | 'config' | 'clicks' | 'log'>>;
  /** Replaces the statistics bound by `createStats`, for a failing `recordClick`. */
  clicks?: Pick<Stats, 'deriveClickFields' | 'recordClick'>;
  countries?: CountryLookup;
  /** Seams of `createStats`: the clock and a hook inside every statistics read. */
  stats?: Pick<StatsDeps, 'now' | 'inReadTransaction' | 'readLimitMs'>;
  /** The directory of the built admin app, as `AppOptions.webRoot`. */
  webRoot?: string;
  /** What `/healthz` checks. Default: always healthy. */
  database?: Pick<Database, 'check'>;
  /** Features registered after those of accounts, links and stats. */
  extraFeatures?: ApiFeature[];
}

/**
 * The app with accounts (fake passwords), links (no title fetch), stats (the fixture country file)
 * and redirect, as `compose.ts` builds it.
 */
export async function statsApp(
  db: Db,
  config: Config = testConfig(),
  deps: StatsAppDeps = {},
): Promise<StatsTestApp> {
  const { logger, lines } = captureLogger();
  const accounts = createAccounts({ db, config, passwords: fakePasswords() });
  const links = createLinks({ db, config, fetchTitle: () => Promise.resolve(null) });
  const stats = createStats({
    db,
    config,
    log: logger,
    countries: deps.countries ?? fixtureCountries(),
    ...deps.stats,
  });
  const redirect = createRedirect({
    db,
    config,
    clicks: deps.clicks ?? stats,
    log: logger,
    ...deps.redirect,
  });
  const app = await buildApp({
    config,
    logger,
    database: deps.database ?? { check: () => Promise.resolve() },
    version: '1.2.3',
    authenticate: accounts.authenticate,
    features: [accounts.feature, links.feature, stats.feature, ...(deps.extraFeatures ?? [])],
    redirect,
    webRoot: deps.webRoot,
  });
  await app.ready();
  return { app, lines, links, config, stats, redirect };
}

export interface ClickRequest {
  /** The connection's address. Default: a public address with no country. */
  remoteAddress?: string;
  forwardedFor?: string;
  userAgent?: string;
  referrer?: string;
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
}

/** Requests `/{keyword}` (or any path) as a visitor, without following the redirect. */
export function clickFrom(
  app: FastifyInstance,
  path: string,
  request: ClickRequest = {},
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { ...request.headers };
  if (request.forwardedFor !== undefined) headers['x-forwarded-for'] = request.forwardedFor;
  if (request.userAgent !== undefined) headers['user-agent'] = request.userAgent;
  if (request.referrer !== undefined) headers['referer'] = request.referrer;
  return app.inject({
    method: request.method ?? 'GET',
    url: path.startsWith('/') ? path : `/${path}`,
    headers,
    remoteAddress: request.remoteAddress ?? '198.51.100.7',
  });
}

/** A redirect answer: 302, the given `Location`, no caching, no indexing, no body, no cookie. */
export function expectRedirect(response: LightMyRequestResponse, location: string): void {
  expect(response.statusCode).toBe(302);
  expect(response.headers['location']).toBe(location);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.headers['x-robots-tag']).toBe('noindex');
  expect(response.headers['set-cookie']).toBeUndefined();
  expect(response.body).toBe('');
}

/** The designed 404 page: status, caching, the same bytes for every miss, nothing of the request. */
export function expectNotFoundPage(response: LightMyRequestResponse): void {
  expect(response.statusCode).toBe(404);
  expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-request-id']).toBeDefined();
  expect(response.body).toBe(errorPages.notFound());
}
