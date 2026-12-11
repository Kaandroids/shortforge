import type { Site } from '../../shared/site.js';
import type { Config } from './config.js';
import type { Db } from './database.js';
import { getSetting } from './settings.js';

/** The stored site name, or "Shortforge" (the settings default). */
export async function getSiteName(db: Db): Promise<string> {
  const name = await getSetting(db, 'site_name');
  return name ?? 'Shortforge';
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
