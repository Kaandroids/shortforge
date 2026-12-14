import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createAccounts } from '../accounts/index.js';
import {
  createLinks,
  type CreateLinkInput,
  type CreateLinkResult,
  type Links,
  type LinksDeps,
} from '../links/index.js';
import type { AuditActor, Config, Db } from '../operations/index.js';
import { fakePasswords } from './accounts.js';
import { buildTestApp, type TestApp } from './app.js';
import { testConfig } from './config.js';

export interface LinksTestApp extends TestApp {
  app: FastifyInstance;
  links: Links;
  config: Config;
}

/**
 * The app with the accounts feature (fake password hashing, the real authenticator) and the links
 * feature. `fetchTitle` answers null unless `deps` gives another, so no test reaches the internet.
 */
export async function linksApp(
  db: Db,
  config: Config = testConfig(),
  deps: Partial<Omit<LinksDeps, 'db' | 'config'>> = {},
): Promise<LinksTestApp> {
  const accounts = createAccounts({ db, config, passwords: fakePasswords() });
  const links = createLinks({ db, config, fetchTitle: () => Promise.resolve(null), ...deps });
  const built = await buildTestApp({
    config,
    authenticate: accounts.authenticate,
    features: [accounts.feature, links.feature],
  });
  await built.app.ready();
  return { ...built, links, config };
}

/**
 * Creates a link through `createLink` with a unique keyword and URL unless the input gives them.
 * Returns the whole result.
 */
export async function createTestLink(
  links: Links,
  actor: AuditActor,
  input: Partial<CreateLinkInput> = {},
): Promise<CreateLinkResult> {
  const token = randomBytes(5).toString('hex');
  return links.createLink(
    { url: `https://example.test/${token}`, keyword: `k${token}`, ...input },
    { actor },
  );
}
