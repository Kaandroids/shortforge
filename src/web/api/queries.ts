import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiKeySchema, meSchema, userSchema } from '../../shared/accounts.js';
import { linkPageSchema, linkSchema } from '../../shared/links.js';
import { pagedResponseSchema } from '../../shared/pagination.js';
import { aboutSchema, setupStatusSchema, siteSchema } from '../../shared/site.js';
import { linkStatsSchema, publicLinkStatsSchema } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { api } from './client.js';

export const queryKeys = {
  me: ['me'] as const,
  site: ['site'] as const,
  setup: ['setup'] as const,
  users: ['users'] as const,
  about: ['about'] as const,
  apiKeys: ['api-keys'] as const,
  links: ['links'] as const,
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
    refetchOnWindowFocus: false,
  });
}

/** The site name, or "Shortforge" while it loads and when `GET /site` fails. */
export function useSiteName(): string {
  return useSite().data?.siteName ?? t('site.defaultName');
}

/**
 * False until `GET /site` has answered once, with data or with an error. A screen waits for it so
 * that the site name does not change under the reader. The query is not refetched on focus or on
 * mount, so a failed read does not send a screen back to waiting.
 */
export function useSiteSettled(): boolean {
  return !useSite().isPending;
}

/** Whether first-run setup is still open; read once per visit to the setup screen. */
export function useSetupStatus() {
  return useQuery({
    queryKey: queryKeys.setup,
    queryFn: () => api('GET', '/setup', { schema: setupStatusSchema }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

const pagedUsersSchema = pagedResponseSchema(userSchema);

/** One page of users, ordered by username. */
export function useUsers(page: number) {
  return useQuery({
    queryKey: [...queryKeys.users, page],
    queryFn: () => api('GET', `/users?page=${page}`, { schema: pagedUsersSchema }),
  });
}

/** The version, the credit and the third-party list. Session only; nothing changes while open. */
export function useAbout() {
  return useQuery({
    queryKey: queryKeys.about,
    queryFn: () => api('GET', '/about', { schema: aboutSchema }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

const apiKeyListSchema = z.object({ items: z.array(apiKeySchema) });

/** The caller's API keys, revoked ones included. The key itself is never in this list. */
export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.apiKeys,
    queryFn: () => api('GET', '/me/api-keys', { schema: apiKeyListSchema }),
  });
}

/**
 * One page of the link list. `search` is the canonical query string of the list state, so the
 * address, the query key and the request agree. The rows of the previous answer stay while the next
 * one loads.
 */
export function useLinks(search: string) {
  return useQuery({
    queryKey: [...queryKeys.links, search],
    queryFn: () =>
      api('GET', search === '' ? '/links' : `/links?${search}`, { schema: linkPageSchema }),
    placeholderData: keepPreviousData,
  });
}

/**
 * One link by id, for the detail page. An answer 404 is final: the page shows "not found".
 * Edits and deletions invalidate `['link', id]`.
 */
export function useLink(id: number | undefined) {
  return useQuery({
    queryKey: ['link', id],
    queryFn: () => api('GET', `/links/${id}`, { schema: linkSchema }),
    enabled: id !== undefined,
    // "Not found" is final and any other failure has its "Try again" button.
    retry: false,
  });
}

/**
 * The public figures of one link. `search` is the query string of the range (empty for the server's
 * default of 30 days by day), so the address, the query key and the request agree. A 404 and a 429
 * are final: the page says so; the earlier answer stays on screen while a new range loads.
 */
export function usePublicStats(
  keyword: string,
  search: string,
  { enabled = true, keepPrevious = true }: { enabled?: boolean; keepPrevious?: boolean } = {},
) {
  return useQuery({
    queryKey: ['publicStats', keyword, search],
    queryFn: () =>
      api(
        'GET',
        search === '' ? `/public/stats/${keyword}` : `/public/stats/${keyword}?${search}`,
        { schema: publicLinkStatsSchema },
      ),
    enabled,
    // A range change keeps the earlier answer on screen; a query that decides something does not.
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    // The server keeps an answer for 60 seconds, so asking again sooner brings nothing new.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/**
 * The figures of one link for the admin panel. `search` is the query string of the range (empty
 * for the server's default of 30 days by day). The earlier answer stays on screen while a new range
 * loads; a 404 (the link is gone) and a 400 (a range the server refuses) are final.
 */
export function useLinkStats(
  id: number,
  search: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: ['linkStats', id, search],
    queryFn: () =>
      api('GET', search === '' ? `/links/${id}/stats` : `/links/${id}/stats?${search}`, {
        schema: linkStatsSchema,
      }),
    enabled,
    placeholderData: keepPreviousData,
    // Admin answers are never cached by the server, and the clicks keep coming: a minute is fresh.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
