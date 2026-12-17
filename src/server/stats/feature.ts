import type { ApiFeature } from '../api/index.js';
import type { Config, Db, DbTransaction, Logger } from '../operations/index.js';
import { openCountryDb, type CountryLookup } from './country-db.js';
import { createFieldDeriver, type Header } from './fields.js';
import {
  recordClick,
  recordHistoricalDays,
  type HistoricalDay,
  type RecordClickOptions,
} from './record.js';
import type {
  ClickFields,
  LinkStats,
  OverallStats,
  PublicLinkStats,
  StatsQuery,
} from '../../shared/stats.js';
import { createFigures, createReadGate, type ReadContext } from './figures.js';
import { adminRoutes } from './routes/admin.js';
import { publicRoutes } from './routes/public.js';

export interface StatsDeps {
  db: Db;
  /** Uses publicUrl and siteTimezone. */
  config: Config;
  log: Pick<Logger, 'warn' | 'error'>;
  /** Default: `openCountryDb()` on the file in the image. */
  countries?: CountryLookup;
  /** Test seam. Default: `() => new Date()`. */
  now?: () => Date;
  /** Test seam: runs inside every statistics read transaction, after its settings are made. */
  /** Test seam: the overall limit of one read, in milliseconds. Default 10,000. */
  readLimitMs?: number;
  inReadTransaction?: (tx: DbTransaction) => Promise<void>;
}

export interface Stats {
  feature: ApiFeature;
  /** The five coarse fields of a click. Synchronous, never throws, keeps nothing it is given. */
  deriveClickFields(ip: string | undefined, userAgent: Header, referrer: Header): ClickFields;
  /** Writes one click; false when the link no longer exists. See `recordClick` of record.ts. */
  recordClick(linkId: number, fields: ClickFields, options?: RecordClickOptions): Promise<boolean>;
  /** Adds imported clicks per day and to the link's total; false when the link does not exist. */
  recordHistoricalDays(
    linkId: number,
    days: readonly HistoricalDay[],
    options?: { tx?: DbTransaction },
  ): Promise<boolean>;
  /** The figures of one link; `query` is checked with `parseStatsQuery`. Undefined for an unknown link. */
  getLinkStats(
    linkId: number,
    query: StatsQuery,
    context?: ReadContext,
  ): Promise<LinkStats | undefined>;
  /** The public subset of the figures of the link with this keyword; undefined when unknown. */
  getPublicLinkStats(
    keyword: string,
    query: StatsQuery,
    context?: ReadContext,
  ): Promise<PublicLinkStats | undefined>;
  /** The figures of all links together. */
  getOverallStats(query: StatsQuery, context?: ReadContext): Promise<OverallStats>;
}

/** Builds the statistics part of the application: the bound functions and the feature. */
export function createStats(deps: StatsDeps): Stats {
  const countries = deps.countries ?? openCountryDb(undefined, deps.log);
  const now = deps.now ?? (() => new Date());
  const deriveClickFields = createFieldDeriver({ countries, publicUrl: deps.config.publicUrl });
  const bound = { db: deps.db, config: deps.config, now };
  // One gate for every statistics read of the process: public and admin together.
  const figures = createFigures({
    db: deps.db,
    config: deps.config,
    log: deps.log,
    now,
    gate: createReadGate(),
    ...(deps.readLimitMs === undefined ? {} : { readLimitMs: deps.readLimitMs }),
    ...(deps.inReadTransaction === undefined ? {} : { inTransaction: deps.inReadTransaction }),
  });
  return {
    feature: {
      name: 'stats',
      routes: async (scope) => {
        await scope.register(
          adminRoutes({ siteTimezone: deps.config.siteTimezone, now, ...figures }),
        );
        await scope.register(
          publicRoutes({
            siteTimezone: deps.config.siteTimezone,
            publicStats: deps.config.publicStats,
            now,
            getPublicLinkStats: (keyword, query, context) =>
              figures.getPublicLinkStats(keyword, query, context),
          }),
        );
      },
    },
    ...figures,
    deriveClickFields,
    recordClick: (linkId, fields, options) => recordClick(bound, linkId, fields, options),
    recordHistoricalDays: (linkId, days, options) =>
      recordHistoricalDays(bound, linkId, days, options),
  };
}
