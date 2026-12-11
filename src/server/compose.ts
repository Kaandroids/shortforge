import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { createAccounts } from './accounts/index.js';
import { buildApp } from './app.js';
import { siteFeature, type Config, type Database, type Logger } from './operations/index.js';

/** The production composition: the accounts module's authenticator and routes in the app. */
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
  return buildApp({
    config,
    version,
    logger,
    database,
    authenticate: accounts.authenticate,
    features: [accounts.feature, siteFeature({ db: database.db, config })],
    webRoot: fileURLToPath(new URL('../web', import.meta.url)),
  });
}
