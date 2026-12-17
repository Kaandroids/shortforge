import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  createAccounts,
  createUser,
  hasUsers,
  purgeExpiredSessions,
  type Passwords,
} from './accounts/index.js';
import { buildApp } from './app.js';
import type { ImportDeps } from './importer/index.js';
import { createLinks, type TitleFetcher } from './links/index.js';
import {
  createSetupGate,
  type CommandContext,
  siteFeature,
  type Config,
  type Database,
  t,
  type Logger,
  type ScheduledTask,
} from './operations/index.js';
import { createRedirect } from './redirect/index.js';
import { createStats, runRetention, type CountryLookup } from './stats/index.js';

/** The test seams of `createFeatures`; production passes none of them. */
export interface FeatureSeams {
  passwords?: Passwords;
  fetchTitle?: TitleFetcher;
  countries?: CountryLookup;
}

/**
 * The assembly of the features: accounts, links, statistics, redirect and the site routes, in the
 * order the API registers them. `createCliApp` and the contract sweep both build the application
 * from this, so the sweep checks what runs.
 */
export function createFeatures(
  deps: { config: Config; logger: Logger; database: Pick<Database, 'db'> } & FeatureSeams,
) {
  const { config, logger } = deps;
  const { db } = deps.database;
  const accounts = createAccounts({ db, config, passwords: deps.passwords });
  const links = createLinks({ db, config, fetchTitle: deps.fetchTitle });
  const stats = createStats({ db, config, log: logger, countries: deps.countries });
  const redirect = createRedirect({ db, config, clicks: stats, log: logger });
  const setup = createSetupGate({ db, hasUsers });
  const site = (version: string) =>
    siteFeature({
      db,
      config,
      setup,
      createUser: (database, input, ctx) => createUser(database, input, ctx, deps.passwords),
      version,
    });
  return { accounts, links, stats, redirect, setup, site };
}

/** The production composition: the accounts and links features and the site routes in the app. */
export async function createCliApp(deps: {
  config: Config;
  logger: Logger;
  database: Database;
  version: string;
}): Promise<FastifyInstance> {
  const { config, logger, database, version } = deps;
  const { accounts, links, stats, redirect, setup, site } = createFeatures(deps);
  // The first unknown-user sign-in must cost the same as any other: wait for the dummy hash.
  await accounts.ready;
  return buildApp({
    config,
    version,
    logger,
    database,
    authenticate: accounts.authenticate,
    features: [accounts.feature, links.feature, stats.feature, site(version)],
    setupRequired: setup.required,
    redirect,
    webRoot: fileURLToPath(new URL('../web', import.meta.url)),
  });
}

/**
 * The dependencies of `import-yourls`: links and statistics are bound once, as `serve` binds
 * them, over the pool of the prepared command context.
 */
export function createImportDeps(context: CommandContext): ImportDeps {
  const { config, logger } = context;
  const { db } = context.database;
  return {
    db,
    config,
    log: logger,
    links: createLinks({ db, config }),
    stats: createStats({ db, config, log: logger }),
  };
}

const DAY_MS = 86_400_000;

/** The periodic tasks of `serve`: click retention after 60 seconds, the session purge after 120. */
export function createTasks(deps: {
  config: Config;
  database: Database;
  logger: Logger;
}): ScheduledTask[] {
  const { config, database, logger } = deps;
  return [
    {
      name: 'click-retention',
      everyMs: DAY_MS,
      firstDelayMs: 60_000,
      run: (signal) =>
        runRetention(database.db, {
          retentionDays: config.clickRetentionDays,
          signal,
          log: logger,
        }),
    },
    {
      name: 'session-purge',
      everyMs: DAY_MS,
      firstDelayMs: 120_000,
      // Ignores the abort signal: each batch of the purge is one atomic statement.
      run: async () => {
        const deleted = await purgeExpiredSessions(database.db);
        logger.info({ deleted }, t('sessions.purged'));
      },
    },
  ];
}
