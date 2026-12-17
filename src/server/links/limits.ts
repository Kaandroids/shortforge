import type { RouteLimit } from '../api/index.js';

/**
 * Link creation: 60 a minute per user, sessions and API keys together. Every route that creates
 * a link, or previews one, uses this constant so that they count in one bucket.
 */
export const LINK_CREATE_LIMIT = {
  max: 60,
  timeWindowMs: 60_000,
  key: 'caller',
  bucket: 'link-create',
} as const satisfies RouteLimit;
