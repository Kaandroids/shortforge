import type { ApiFeature } from '../api/index.js';
import type { Config, Db, Logger } from '../operations/index.js';
import { openCountryDb, type CountryLookup } from './country-db.js';
import { createFieldDeriver } from './fields.js';
import { recordClick, type RecordClickOptions } from './record.js';
import type { ClickFields } from '../../shared/stats.js';

export interface StatsDeps {
  db: Db;
  /** Uses publicUrl and siteTimezone. */
  config: Config;
  log: Pick<Logger, 'warn' | 'error'>;
  /** Default: `openCountryDb()` on the file in the image. */
  countries?: CountryLookup;
  /** Test seam. Default: `() => new Date()`. */
  now?: () => Date;
}

export interface Stats {
  feature: ApiFeature;
  /** The five coarse fields of a click. Synchronous, never throws, keeps nothing it is given. */
  deriveClickFields(
    ip: string | undefined,
    userAgent: string | undefined,
    referrer: string | undefined,
  ): ClickFields;
  /** Writes one click; false when the link no longer exists. See `recordClick` of record.ts. */
  recordClick(linkId: number, fields: ClickFields, options?: RecordClickOptions): Promise<boolean>;
}

/** Builds the statistics part of the application: the bound functions and the feature. */
export function createStats(deps: StatsDeps): Stats {
  const countries = deps.countries ?? openCountryDb(undefined, deps.log);
  const now = deps.now ?? (() => new Date());
  const deriveClickFields = createFieldDeriver({ countries, publicUrl: deps.config.publicUrl });
  const bound = { db: deps.db, config: deps.config, now };
  return {
    // The statistics routes arrive with the figure queries; none exists yet.
    feature: { name: 'stats', routes: () => Promise.resolve() },
    deriveClickFields,
    recordClick: (linkId, fields, options) => recordClick(bound, linkId, fields, options),
  };
}
