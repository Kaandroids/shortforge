import { createHash } from 'node:crypto';
import rateLimit, { type CreateRateLimitOptions } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest, preValidationAsyncHookHandler } from 'fastify';
import { problem, type ProblemError } from '../../shared/problem.js';
import { addressKey, networkKey } from '../operations/index.js';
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
 * validation, so it must treat `request.body` and `request.query` as `unknown`. The value is
 * lowercased and NFC-normalised here, so a function key must return the same canonical form that
 * the lookup uses. Methods that share one route options object share one counter.
 */
export function routeLimitValue(
  request: FastifyRequest,
  key: RouteLimit['key'] = 'caller',
): string {
  const fallback = (): string =>
    request.auth ? `user:${request.auth.user.id}` : `address:${addressKey(request.ip)}`;
  if (key === 'caller') return fallback();
  if (key === 'address') return `address:${addressKey(request.ip)}`;
  if (key === 'network') return `network:${networkKey(request.ip)}`;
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
  await scope.register(rateLimit, {
    global: false,
    cache: CACHE_SIZE,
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
  const byPrefix = new Map<string, { limiter: Limiter; entry: RouteLimit }>();
  return {
    address,
    caller: asHook(caller),
    public: asHook(publicLimiter),
    forRoute(methods, path, limit) {
      const entries: readonly RouteLimit[] = isList(limit) ? limit : [limit];
      const label = [...new Set(methods.map((method) => (method === 'HEAD' ? 'GET' : method)))];
      const names = new Set<string>();
      for (const entry of entries) {
        if (entry.bucket === undefined) continue;
        const where = `${label.join('|')} ${path}`;
        if (!/^[a-z0-9-]+$/.test(entry.bucket)) {
          throw new Error(`${where}: a rate-limit bucket name uses only a-z, 0-9 and "-"`);
        }
        if (names.has(entry.bucket)) {
          throw new Error(`${where}: the rate-limit bucket "${entry.bucket}" is used twice`);
        }
        names.add(entry.bucket);
      }
      return entries.map((entry, index) => {
        const prefix =
          entry.bucket === undefined
            ? `route:${label.join('|')} ${path}#${index}:`
            : `bucket:${entry.bucket}:`;
        const known = byPrefix.get(prefix);
        if (known !== undefined) {
          if (
            entry.bucket !== undefined &&
            (known.entry.max !== entry.max ||
              known.entry.timeWindowMs !== entry.timeWindowMs ||
              known.entry.key !== entry.key)
          ) {
            throw new Error(
              `${label.join('|')} ${path}: the entries of the rate-limit bucket "${entry.bucket}" must agree in max, timeWindowMs and key`,
            );
          }
          return asHook(known.limiter);
        }
        const limiter = create(
          entry,
          (request) => `${prefix}${routeLimitValue(request, entry.key)}`,
        );
        byPrefix.set(prefix, { limiter, entry });
        return asHook(limiter);
      });
    },
  };
}

export interface AttemptLimit {
  /**
   * Counts one attempt for `key` and returns the start of the window it was counted in, the token
   * that `refund` takes; throws problem.rateLimited when the count is now over `max`.
   */
  count(key: string): number;
  /**
   * Takes back one attempt of `key`: used when a current password proves correct. With `window`
   * (from `count` or `window`), only while that window is still the current one.
   */
  refund(key: string, window?: number): void;
  /** True while `key` has at least one attempt counted in its current window. Changes nothing. */
  holds(key: string): boolean;
  /** The start of the current window of `key`, or undefined when it has none. Changes nothing. */
  window(key: string): number | undefined;
  /**
   * The 429 that counting `key` now would throw, with the seconds left at this moment, or
   * undefined when the next attempt would be let through. Changes nothing.
   */
  refusal(key: string): ProblemError | undefined;
}

/**
 * A counter that a handler calls with its own key, for limits that need the validated body or
 * the caller. In memory only: a fixed window per key and a least-recently-used map of `size`
 * entries. Keys are NFC-normalised and lowercased; a key over 64 characters is replaced by its
 * SHA-256. It never logs and never stores anything but the key and its count.
 */
export function createAttemptLimit(spec: {
  max: number;
  timeWindowMs: number;
  size: number;
  now?: () => number;
}): AttemptLimit {
  const now = spec.now ?? (() => Date.now());
  const entries = new Map<string, { count: number; windowStart: number }>();

  const normalise = (key: string): string => {
    const normal = key.normalize('NFC').toLowerCase();
    return normal.length > MAX_KEY_VALUE
      ? createHash('sha256').update(normal).digest('hex')
      : normal;
  };

  /** The live entry of `key`, moved to the newest place, or undefined. */
  const touch = (key: string, at: number): { count: number; windowStart: number } | undefined => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    entries.delete(key);
    if (at - entry.windowStart >= spec.timeWindowMs) return undefined;
    entries.set(key, entry);
    return entry;
  };

  /** The current entry of `key` without moving it, or undefined. */
  const peek = (key: string, at: number): { count: number; windowStart: number } | undefined => {
    const entry = entries.get(normalise(key));
    return entry === undefined || at - entry.windowStart >= spec.timeWindowMs ? undefined : entry;
  };

  const refused = (entry: { windowStart: number }, at: number): ProblemError => {
    const left = Math.min(spec.timeWindowMs, entry.windowStart + spec.timeWindowMs - at);
    return problem.rateLimited(Math.max(1, Math.ceil(left / 1000)));
  };

  return {
    count(rawKey) {
      const key = normalise(rawKey);
      const at = now();
      const entry = touch(key, at) ?? { count: 0, windowStart: at };
      entry.count += 1;
      entries.set(key, entry);
      while (entries.size > spec.size) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
      if (entry.count > spec.max) throw refused(entry, at);
      return entry.windowStart;
    },
    refund(rawKey, window) {
      const key = normalise(rawKey);
      const entry = touch(key, now());
      if (entry === undefined) return;
      if (window !== undefined && entry.windowStart !== window) return;
      entry.count = Math.max(0, entry.count - 1);
      entries.set(key, entry);
    },
    holds(rawKey) {
      const entry = peek(rawKey, now());
      return entry !== undefined && entry.count > 0;
    },
    window(rawKey) {
      return peek(rawKey, now())?.windowStart;
    },
    refusal(rawKey) {
      const at = now();
      const entry = peek(rawKey, at);
      return entry !== undefined && entry.count >= spec.max ? refused(entry, at) : undefined;
    },
  };
}
