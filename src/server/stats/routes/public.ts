import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dayOf } from '../../../shared/days.js';
import { checkKeyword } from '../../../shared/links.js';
import { problem } from '../../../shared/problem.js';
import {
  publicLinkStatsSchema,
  statsQuerySchema,
  type PublicLinkStats,
  type StatsQuery,
} from '../../../shared/stats.js';
import { t } from '../../../shared/strings.js';
import type { ReadContext } from '../figures.js';
import { parseStatsQuery } from '../query.js';

export interface PublicRouteDeps {
  siteTimezone: string;
  publicStats: boolean;
  now: () => Date;
  getPublicLinkStats(
    keyword: string,
    query: StatsQuery,
    context: ReadContext,
  ): Promise<PublicLinkStats | undefined>;
}

export const publicRoutes =
  (deps: PublicRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    scope.get(
      '/public/stats/:keyword',
      {
        config: { auth: 'none' },
        schema: {
          summary: 'Read the public statistics of a link',
          description:
            'Public, no sign-in. Clicks of one link: a series, the last 24 hours, a summary and countries; never referrers, technology or visitors. Answers are kept for 60 seconds. Every cause of a missing page answers 404 with one text: statistics switched off (`PUBLIC_STATS`), an invalid keyword and an unknown keyword. The series has one point per bucket of the range, zeros included. Ranges reach at most 366 days, 156 weeks or 120 months.',
          params: z.object({ keyword: z.string() }),
          querystring: statsQuerySchema,
          response: { 200: publicLinkStatsSchema },
        },
      },
      async (request) => {
        // The order is part of the contract: schema (400), switch (404), keyword (404), range (400).
        if (!deps.publicStats || !checkKeyword(request.params.keyword).ok) {
          throw problem.notFound(t('links.notFound'));
        }
        const now = deps.now();
        const query = parseStatsQuery(request.query, { today: dayOf(now, deps.siteTimezone) });
        const stats = await deps.getPublicLinkStats(request.params.keyword, query, {
          now,
          requestId: request.id,
        });
        if (stats === undefined) throw problem.notFound(t('links.notFound'));
        return stats;
      },
    );
    return Promise.resolve();
  };
