import { createHash } from 'node:crypto';
import rateLimit, { type CreateRateLimitOptions } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest, preValidationAsyncHookHandler } from 'fastify';
import { problem } from '../../shared/problem.js';
import { addressKey } from '../operations/index.js';
import type { RouteLimit } from './auth.js';

const MINUTE_MS = 60_000;

/** Per client address, on the whole scope, before body parsing and authentication. */
export const ADDRESS_LIMIT = { max: 1200, timeWindowMs: MINUTE_MS } as const;
/** Per API key or session; per address when no caller was identified. */
export const API_LIMIT = { max: 600, timeWindowMs: MINUTE_MS } as const;
/** Per address, shared by every route that needs no credentials. */
export const PUBLIC_LIMIT = { max: 120, timeWindowMs: MINUTE_MS } as const;
/** Entries of each in-memory store (the plugin's own default is 5000). */
export const CACHE_SIZE = 10_000;

const MAX_KEY_VALUE = 64;

/** A limiter counts the request and throws the 429 Problem when its limit is exceeded. */
export type Limiter = (request: FastifyRequest) => Promise<void>;

export interface Limiters {
  /** Hook of the scope: `onRequest`. */
  address: Limiter;
  /** Route hook: the caller's counter, after `identify`. */
  caller: preValidationAsyncHookHandler;
  /** Route hook: the shared counter of routes without credentials. */
  public: preValidationAsyncHookHandler;
  /** Route hooks of the `limit` option of a route, one per entry. */
  forRoute(
    methods: readonly string[],
    path: string,
    limit: RouteLimit | readonly RouteLimit[],
  ): preValidationAsyncHookHandler[];
}

function isList(limit: RouteLimit | readonly RouteLimit[]): limit is readonly RouteLimit[] {
  return Array.isArray(limit);
}

function callerKey(request: FastifyRequest): string {
  const auth = request.auth;
  if (auth === null || auth === undefined) return `address:${addressKey(request.ip)}`;
  const id = auth.via === 'key' ? auth.keyId : auth.sessionId;
  return id === undefined ? `user:${auth.user.id}` : `${auth.via}:${id}`;
}

/**
 * The value that a route limit counts by, without its route prefix. A function runs before
 * validation, so it must treat `request.body` and `request.query` as `unknown`.
 */
export function routeLimitValue(
  request: FastifyRequest,
  key: RouteLimit['key'] = 'caller',
): string {
  const fallback = (): string =>
    request.auth ? `user:${request.auth.user.id}` : `address:${addressKey(request.ip)}`;
  if (key === 'caller') return fallback();
  if (key === 'address') return `address:${addressKey(request.ip)}`;
  let value: string | undefined;
  try {
    value = key(request);
  } catch {
    return fallback();
  }
  if (value === undefined || value === '') return fallback();
  const normal = value.normalize('NFC').toLowerCase();
  const short =
    normal.length > MAX_KEY_VALUE ? createHash('sha256').update(normal).digest('hex') : normal;
  return `fn:${short}`;
}

/**
 * Registers `@fastify/rate-limit` in the scope, with no route option acted on and no header
 * written, and builds the limiters of the API.
 *
 * The plugin's own request handlers are not used: they share one "already ran" flag per
 * request, so a second limiter on the same request would be skipped. The limiters call the
 * plugin's counter (`createRateLimit`) and answer with the Problem themselves.
 */
export async function createLimiters(scope: FastifyInstance): Promise<Limiters> {
  const off = {
    'x-ratelimit-limit': false,
    'x-ratelimit-remaining': false,
    'x-ratelimit-reset': false,
    'retry-after': false,
  };
  await scope.register(rateLimit, {
    global: false,
    cache: CACHE_SIZE,
    addHeaders: off,
    addHeadersOnExceeding: {
      'x-ratelimit-limit': false,
      'x-ratelimit-remaining': false,
      'x-ratelimit-reset': false,
    },
  });

  const create = (
    spec: { max: number; timeWindowMs: number },
    keyOf: (request: FastifyRequest) => string,
  ): Limiter => {
    const options: CreateRateLimitOptions & { cache: number } = {
      max: spec.max,
      timeWindow: spec.timeWindowMs,
      keyGenerator: keyOf,
      cache: CACHE_SIZE,
    };
    const count = scope.createRateLimit(options);
    return async (request) => {
      const result = await count(request);
      if (result.isAllowed || !result.isExceeded) return;
      throw problem.rateLimited(Math.max(1, Math.ceil(result.ttl / 1000)));
    };
  };

  const address = create(ADDRESS_LIMIT, (request) => `addr:${addressKey(request.ip)}`);
  const caller = create(API_LIMIT, callerKey);
  const publicLimiter = create(PUBLIC_LIMIT, (request) => `public:${addressKey(request.ip)}`);
  const asHook = (limiter: Limiter): preValidationAsyncHookHandler => limiter;

  // A `HEAD` route copies its `GET`, and shares its counters.
  const byPrefix = new Map<string, Limiter>();
  return {
    address,
    caller: asHook(caller),
    public: asHook(publicLimiter),
    forRoute(methods, path, limit) {
      const entries: readonly RouteLimit[] = isList(limit) ? limit : [limit];
      const label = [...new Set(methods.map((method) => (method === 'HEAD' ? 'GET' : method)))];
      return entries.map((entry, index) => {
        const prefix = `route:${label.join('|')} ${path}#${index}:`;
        let limiter = byPrefix.get(prefix);
        if (limiter === undefined) {
          limiter = create(entry, (request) => `${prefix}${routeLimitValue(request, entry.key)}`);
          byPrefix.set(prefix, limiter);
        }
        return asHook(limiter);
      });
    },
  };
}
