import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { siteSchema } from '../../shared/site.js';
import type { Config } from './config.js';
import type { Db } from './database.js';
import { siteBody } from './site.js';

export interface SiteFeatureDeps {
  db: Db;
  config: Config;
}

/**
 * The feature `site`: the routes of operations under `/api/v1`. It is a plain Fastify plugin, so
 * operations imports nothing from api; the composition root hands it to the API.
 */
export function siteFeature({ db, config }: SiteFeatureDeps): {
  name: string;
  routes: FastifyPluginAsyncZod;
} {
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
      return Promise.resolve();
    },
  };
}
