import { formatDateTime } from '../../shared/format.js';
import { useSite } from '../api/queries.js';

/**
 * Writes a timestamp of the API (an ISO 8601 string) in the site's time zone. Until the site is
 * known, and when `GET /site` fails, the zone is UTC.
 */
export function useFormatDateTime(): (iso: string) => string {
  const timeZone = useSite().data?.siteTimezone ?? 'UTC';
  return (iso) => formatDateTime(new Date(iso), timeZone);
}
