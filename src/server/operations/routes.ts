import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { prefixFields, problem, ProblemError } from '../../shared/problem.js';
import {
  aboutSchema,
  setupBodySchema,
  setupDoneSchema,
  setupStatusSchema,
  siteBodySchema,
  siteSchema,
  type About,
} from '../../shared/site.js';
import { t } from '../../shared/strings.js';
import { audit, type AuditContext } from './audit.js';
import type { Config } from './config.js';
import type { Db } from './database.js';
import { deleteSetting, getSetting, setSetting } from './settings.js';
import { tokenMatches, type SetupGate } from './setup.js';
import { siteBody } from './site.js';
import { readThirdParty } from './third-party.js';
import { readVersion } from './version.js';
import { getLogger } from './logger.js';

/** Accounts' `createUser`, passed in by the composition root. */
export type CreateUser = (
  db: Db,
  input: { username: string; password: string },
  ctx: AuditContext,
) => Promise<{ id: string; username: string }>;

export interface SiteFeatureDeps {
  db: Db;
  config: Config;
  setup: SetupGate;
  createUser: CreateUser;
  /** The version `GET /about` shows. Default: the one in package.json. */
  version?: string;
  /** Where the third-party list is read from, once. Default: `dist/third-party.json`. */
  thirdPartyFile?: URL;
}

/** YOURLS, credited on the About screen: Shortforge is an unofficial rewrite of it. */
const YOURLS = { name: 'YOURLS', url: 'https://yourls.org', licence: 'MIT' } as const;

/** Ten attempts in 15 minutes per address, on top of the public limit. */
export const SETUP_LIMIT = { max: 10, timeWindowMs: 900_000, key: 'address' } as const;

/**
 * The feature `site`: the routes of operations under `/api/v1`. It is a plain Fastify plugin, so
 * operations imports nothing from api; the composition root hands it to the API.
 */
export function siteFeature({
  db,
  config,
  setup,
  createUser,
  version,
  thirdPartyFile,
}: SiteFeatureDeps): {
  name: string;
  routes: FastifyPluginAsyncZod;
} {
  // Read at the first call and kept; nothing is fetched at run time.
  let components: About['components'] | undefined;
  const loadComponents = (): About['components'] => {
    components ??= readThirdParty(thirdPartyFile, (reason) => {
      getLogger().error({ reason }, t('about.thirdPartyInvalid'));
    });
    return components;
  };

  return {
    name: 'site',
    routes: (scope) => {
      scope.get(
        '/site',
        {
          config: { auth: 'none' },
          schema: {
            summary: 'The site name, address and time zone',
            description: 'Public: the sign-in page shows the site name.',
            response: { 200: siteSchema },
          },
        },
        () => siteBody(db, config),
      );

      scope.patch(
        '/site',
        {
          config: { auth: 'session' },
          schema: {
            summary: 'Change the site name',
            description: 'Session only. The name is trimmed and has 1 to 64 characters.',
            body: siteBodySchema,
            response: { 200: siteSchema },
          },
        },
        async (request) => {
          const caller = request.auth;
          if (caller === null) throw problem.unauthenticated();
          await setSetting(db, 'site_name', request.body.siteName);
          audit('site.renamed', caller.user, { requestId: request.id });
          return siteBody(db, config);
        },
      );

      scope.get(
        '/about',
        {
          config: { auth: 'session' },
          schema: {
            summary: 'The version, the YOURLS credit and the third-party list',
            description: 'Session only. Nothing is fetched: there is no update check.',
            response: { 200: aboutSchema },
          },
        },
        () => ({
          version: version ?? readVersion(),
          yourls: YOURLS,
          components: loadComponents(),
        }),
      );

      scope.get(
        '/setup',
        {
          config: { auth: 'none' },
          schema: {
            summary: 'Whether first-run setup is open',
            description: 'Public. `required` is true only while no user exists.',
            response: { 200: setupStatusSchema },
          },
        },
        async () => ({ required: await setup.required() }),
      );

      scope.post(
        '/setup',
        {
          config: { auth: 'none', limit: SETUP_LIMIT },
          schema: {
            summary: 'Complete first-run setup',
            description:
              'Public while no user exists, and it needs the setup token from the server log. Creates the first user and stores the site name. It does not sign the user in.',
            body: setupBodySchema,
            response: { 201: setupDoneSchema },
          },
        },
        (request, reply) =>
          setup.exclusive(async () => {
            const { token, siteName, username, password } = request.body;
            if (!(await setup.required())) throw problem.notFound();

            const storedHash = await getSetting(db, 'setup_token_hash');
            if (!tokenMatches(token, storedHash)) {
              audit('setup.failed', null, { requestId: request.id });
              throw problem.forbidden(t('setup.tokenInvalidDetail'), t('setup.tokenInvalid'));
            }

            let user: { id: string; username: string };
            try {
              user = await createUser(
                db,
                { username, password },
                {
                  actor: null,
                  requestId: request.id,
                },
              );
            } catch (err) {
              throw err instanceof ProblemError ? prefixFields(err, 'body') : err;
            }
            // From here setup is closed, even if the next writes fail: the name is editable on
            // the About screen and the next start deletes a stale hash.
            setup.markDone();
            await setSetting(db, 'site_name', siteName);
            await deleteSetting(db, 'setup_token_hash');
            audit('setup.completed', user, { requestId: request.id });
            reply.code(201);
            return { username: user.username };
          }),
      );
      return Promise.resolve();
    },
  };
}
