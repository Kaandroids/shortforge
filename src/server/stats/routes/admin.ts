import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { dayOf } from '../../../shared/days.js';
import { linkParamsSchema } from '../../../shared/links.js';
import { problem } from '../../../shared/problem.js';
import {
  linkStatsSchema,
  overallStatsSchema,
  statsQuerySchema,
  type LinkStats,
  type OverallStats,
  type StatsQuery,
  type StatsQueryInput,
} from '../../../shared/stats.js';
import { t } from '../../../shared/strings.js';
import { parseStatsQuery } from '../query.js';

export interface AdminRouteDeps {
  siteTimezone: string;
  now: () => Date;
  getLinkStats(linkId: number, query: StatsQuery): Promise<LinkStats | undefined>;
  getOverallStats(query: StatsQuery): Promise<OverallStats>;
}

const RANGE_NOTE =
  'The series has one point per bucket of the range, zeros included. Ranges reach at most 366 days, 156 weeks or 120 months. Country and referrer details cover only the days whose click events are still kept (`breakdownFrom`).';

export const adminRoutes =
  (deps: AdminRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    const query = (raw: StatsQueryInput): StatsQuery =>
      parseStatsQuery(raw, { today: dayOf(deps.now(), deps.siteTimezone) });

    scope.get(
      '/links/:id/stats',
      {
        schema: {
          summary: 'Read the statistics of a link',
          description: `Clicks of one link: a series, the last 24 hours, a summary, countries and referrer hosts. ${RANGE_NOTE}`,
          params: linkParamsSchema,
          querystring: statsQuerySchema,
          response: { 200: linkStatsSchema },
        },
      },
      async (request) => {
        const checked = query(request.query);
        const stats = await deps.getLinkStats(request.params.id, checked);
        if (stats === undefined) throw problem.notFound(t('links.notFound'));
        return stats;
      },
    );

    scope.get(
      '/stats',
      {
        schema: {
          summary: 'Read the statistics of all links',
          description: `Clicks of all links together, with the number of links and clicks. ${RANGE_NOTE}`,
          querystring: statsQuerySchema,
          response: { 200: overallStatsSchema },
        },
      },
      (request) => deps.getOverallStats(query(request.query)),
    );
    return Promise.resolve();
  };
