import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { createAccounts, createUser, hasUsers } from './accounts/index.js';
import { buildApp } from './app.js';
import { createLinks } from './links/index.js';
import {
  createSetupGate,
  siteFeature,
  type Config,
  type Database,
  type Logger,
} from './operations/index.js';
import { createRedirect } from './redirect/index.js';
import { createStats } from './stats/index.js';

/** The production composition: the accounts and links features and the site routes in the app. */
export async function createCliApp(deps: {
  config: Config;
  logger: Logger;
  database: Database;
  version: string;
}): Promise<FastifyInstance> {
  const { config, logger, database, version } = deps;
  const accounts = createAccounts({ db: database.db, config });
  // The first unknown-user sign-in must cost the same as any other: wait for the dummy hash.
  await accounts.ready;
  const links = createLinks({ db: database.db, config });
  const stats = createStats({ db: database.db, config, log: logger });
  const redirect = createRedirect({ db: database.db, config, clicks: stats, log: logger });
  const setup = createSetupGate({ db: database.db, hasUsers });
  return buildApp({
    config,
    version,
    logger,
    database,
    authenticate: accounts.authenticate,
    features: [
      accounts.feature,
      links.feature,
      stats.feature,
      siteFeature({ db: database.db, config, setup, createUser, version }),
    ],
    setupRequired: setup.required,
    redirect,
    webRoot: fileURLToPath(new URL('../web', import.meta.url)),
  });
}
