import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { linkPageSchema, listQuerySchema } from '../../../shared/links.js';
import { pageInfo } from '../../api/index.js';
import type { Config, Db } from '../../operations/index.js';
import { toLinkBody } from '../body.js';
import { listLinks, parseListQuery } from '../list.js';

export interface ListRouteDeps {
  db: Db;
  config: Config;
}

export const listRoutes =
  ({ db, config }: ListRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    scope.get(
      '/links',
      {
        schema: {
          summary: 'List links',
          description:
            'Search, filter, sort and page the links. All filters apply together; `summary` carries the totals of all links and the clicks of the matching ones. Ties sort by id, newest first.',
          querystring: listQuerySchema,
          response: { 200: linkPageSchema },
        },
      },
      async (request) => {
        const query = parseListQuery(request.query);
        const list = await listLinks({ db, siteTimezone: config.siteTimezone }, query, {
          requestId: request.id,
        });
        return {
          items: list.items.map((item) => toLinkBody(item, config.publicUrl, list.usernames)),
          ...pageInfo(query.page, query.pageSize, list.totalItems),
          summary: list.summary,
        };
      },
    );
    return Promise.resolve();
  };
