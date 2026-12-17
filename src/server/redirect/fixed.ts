import type { FastifyInstance } from 'fastify';
import type { AppFiles } from '../links/index.js';
import type { Config } from '../operations/index.js';
import { notFound } from './pages.js';

/** Keywords such as `apiary` are not blocked: the trailing slash keeps the rule to the two trees. */
export const ROBOTS_TXT = 'User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n';

const ONE_DAY = 'public, max-age=86400';

export interface FixedRoutesDeps {
  config: Pick<Config, 'homeUrl'>;
  /** The files of the built admin app. Unset when the app is not served. */
  appFiles?: AppFiles;
}

/**
 * The fixed public answers: `/`, `/robots.txt` and `/favicon.ico`. They match the path alone, so
 * a query string changes nothing, they never touch the database and they do not depend on
 * `PUBLIC_URL`. `HEAD` is answered by Fastify's own head route of each `GET`.
 */
export function registerFixedRoutes(app: FastifyInstance, deps: FixedRoutesDeps): void {
  app.get('/', async (_request, reply) =>
    reply
      .code(302)
      .header('Cache-Control', 'no-store')
      .redirect(deps.config.homeUrl ?? '/admin'),
  );

  app.get('/robots.txt', async (_request, reply) =>
    reply
      .code(200)
      .header('Cache-Control', ONE_DAY)
      .type('text/plain; charset=utf-8')
      .send(ROBOTS_TXT),
  );

  app.get('/favicon.ico', async (_request, reply) => {
    if (deps.appFiles === undefined) {
      return reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(notFound());
    }
    await deps.appFiles.send(reply, 'favicon.ico', ONE_DAY);
    return reply;
  });
}
