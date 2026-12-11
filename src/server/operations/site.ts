import type { Site } from '../../shared/site.js';
import type { Config } from './config.js';
import type { Db } from './database.js';
import { getSetting } from './settings.js';

/** The stored site name, or "Shortforge" (the default of the setting). */
export async function getSiteName(db: Db): Promise<string> {
  // `site_name` always has a default, so this is never undefined.
  return (await getSetting(db, 'site_name')) as string;
}

/** The body of `GET /site`. */
export async function siteBody(
  db: Db,
  config: Pick<Config, 'publicUrl' | 'publicStats' | 'siteTimezone'>,
): Promise<Site> {
  return {
    siteName: await getSiteName(db),
    publicUrl: config.publicUrl,
    publicStats: config.publicStats,
    siteTimezone: config.siteTimezone,
  };
}
