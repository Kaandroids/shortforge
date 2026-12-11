import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { meSchema } from '../../shared/accounts.js';
import { siteSchema } from '../../shared/site.js';
import { t } from '../../shared/strings.js';
import { api } from './client.js';

export const queryKeys = {
  me: ['me'] as const,
  site: ['site'] as const,
};

/** The signed-in user. A 401 sends the browser to the login route (see the API client). */
export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api('GET', '/me', { schema: meSchema }),
    // Components that mount later share the answer; focus returning after a minute checks again.
    staleTime: 60_000,
  });
}

/** The public facts about the site. */
export function useSite() {
  return useQuery({
    queryKey: queryKeys.site,
    queryFn: () => api('GET', '/site', { schema: siteSchema }),
    staleTime: 5 * 60_000,
    // A failed read is not repeated whenever a component mounts; the fallback name serves.
    retryOnMount: false,
  });
}

/** The site name, or "Shortforge" while it loads and when `GET /site` fails. */
export function useSiteName(): string {
  return useSite().data?.siteName ?? t('site.defaultName');
}

/**
 * False until `GET /site` has answered once, with data or with an error; true from then on, also
 * while a later refetch runs. A screen waits for it so that the site name does not change under
 * the reader, and never goes back to waiting.
 */
export function useSiteSettled(): boolean {
  const site = useSite();
  const [settled, setSettled] = useState(false);
  if (!settled && !site.isPending) setSettled(true);
  return settled || !site.isPending;
}
