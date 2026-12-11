import type {
  FastifyInstance,
  FastifyRequest,
  RouteOptions,
  preValidationAsyncHookHandler,
} from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { problem, problemSchema, ProblemError } from '../../shared/problem.js';
import { refuseBody } from './no-body.js';
import type { Authenticate } from './auth.js';

export const API_PREFIX = '/api/v1';
export const BODY_LIMIT = 65536;

/** `METHOD path`, the path relative to `/api/v1`. No setting or option extends this list. */
export const PUBLIC_ROUTES = [
  'POST /session',
  'GET /setup',
  'POST /setup',
  'GET /site',
  'GET /openapi.json',
  'GET /public/stats/:keyword',
] as const;

export interface RouteContext {
  authenticate: Authenticate;
}

export interface ApiFeature {
  /** The OpenAPI tag, for example `links`. */
  name: string;
  /** Paths relative to `/api/v1`, for example `/links`. */
  routes: FastifyPluginAsyncZod;
}

const bodyMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isStrictObject(schema: unknown): boolean {
  return schema instanceof z.ZodObject && schema.def.catchall instanceof z.ZodNever;
}

function hasSuccessResponse(response: unknown): boolean {
  if (typeof response !== 'object' || response === null) return false;
  return Object.keys(response).some((key) => /^2(\d\d|xx)$/i.test(key));
}

function checkPath(where: string, path: string): void {
  for (const segment of path.split('/')) {
    const isParameter = /^:\w+$/.test(segment);
    const strayParameter = segment.includes(':') && !isParameter;
    if (strayParameter || segment.includes('(') || (segment.includes('*') && segment !== '*')) {
      throw new Error(
        `${where}: a path may use only whole ':name' segments and a trailing '*'; "${path}" does not`,
      );
    }
  }
}

/** The 401 that `identify` remembers until `requireAuth` has let the rate limits count it. */
const remembered = new WeakMap<object, ProblemError>();

function createHooks(context: RouteContext): {
  identify: preValidationAsyncHookHandler;
  requireAuth: preValidationAsyncHookHandler;
} {
  return {
    async identify(request: FastifyRequest) {
      try {
        request.auth = await context.authenticate(request);
      } catch (error) {
        if (!(error instanceof ProblemError)) throw error;
        remembered.set(request, error);
        return;
      }
      if (request.auth === null) remembered.set(request, problem.unauthenticated());
    },
    requireAuth(request: FastifyRequest) {
      const failure = remembered.get(request);
      return failure === undefined ? Promise.resolve() : Promise.reject(failure);
    },
  };
}

/**
 * The `onRoute` hook of one feature: checks every route of it, including the `HEAD` routes that
 * Fastify adds for each `GET`, and installs what the framework guarantees.
 */
export function routeRules(feature: string, context: RouteContext) {
  const { identify, requireAuth } = createHooks(context);
  return (routeOptions: RouteOptions): void => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const path = routeOptions.url.startsWith(API_PREFIX)
      ? routeOptions.url.slice(API_PREFIX.length)
      : routeOptions.url;
    for (const method of methods) {
      const where = `${feature}: ${method} ${path}`;
      const config = (routeOptions.config ??= {});
      const auth = (config.auth ??= 'required');
      const schema = (routeOptions.schema ??= {}) as Record<string, unknown>;

      if (typeof schema['summary'] !== 'string' || schema['summary'] === '') {
        throw new Error(`${where}: the route needs schema.summary`);
      }
      if (!hasSuccessResponse(schema['response'])) {
        throw new Error(`${where}: the route needs a 2xx entry in schema.response`);
      }
      // The `HEAD` route of a public `GET` is as public as the `GET`.
      const listed = `${method === 'HEAD' ? 'GET' : method} ${path}`;
      if (auth === 'none' && !(PUBLIC_ROUTES as readonly string[]).includes(listed)) {
        throw new Error(`${where}: auth 'none' is allowed only for the routes of PUBLIC_ROUTES`);
      }
      if ((config as { rateLimit?: unknown }).rateLimit !== undefined) {
        throw new Error(`${where}: use config.limit, not config.rateLimit`);
      }
      checkPath(where, path);
      for (const part of ['body', 'querystring'] as const) {
        if (schema[part] !== undefined && !isStrictObject(schema[part])) {
          throw new Error(`${where}: schema.${part} must be a z.strictObject`);
        }
      }

      schema['querystring'] ??= z.strictObject({});
      const response = schema['response'] as Record<string, unknown>;
      response['4xx'] ??= problemSchema;
      response['5xx'] ??= problemSchema;
      schema['tags'] = [feature];
      if (auth === 'none') schema['security'] = [];
      routeOptions.bodyLimit = BODY_LIMIT;

      // The limiters of the rate-limit issue go between `identify` and `requireAuth`.
      const hooks: preValidationAsyncHookHandler[] =
        auth === 'required' ? [identify, requireAuth] : [];
      if (bodyMethods.has(method) && schema['body'] === undefined) hooks.push(refuseBody);
      const own = routeOptions.preValidation;
      routeOptions.preValidation = [
        ...hooks,
        ...(own === undefined ? [] : Array.isArray(own) ? own : [own]),
      ];
    }
  };
}

/** Registers a feature in its own child scope, with its routes checked by `routeRules`. */
export async function registerFeature(
  scope: FastifyInstance,
  feature: ApiFeature,
  context: RouteContext,
): Promise<void> {
  await scope.register(async (child) => {
    child.addHook('onRoute', routeRules(feature.name, context));
    await child.register(feature.routes);
  });
}
