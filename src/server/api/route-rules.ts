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

/** Hooks that run before `identify` and `requireAuth`; features may not add them. */
const FORBIDDEN_HOOKS = ['onRequest', 'preParsing', 'preValidation'] as const;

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
      }
    },
    requireAuth(request: FastifyRequest) {
      const failure = remembered.get(request);
      if (failure !== undefined) return Promise.reject(failure);
      // Only a caller with a user passes; null, undefined or anything else is no caller.
      const caller: unknown = request.auth;
      const known = typeof caller === 'object' && caller !== null && 'user' in caller;
      return known ? Promise.resolve() : Promise.reject(problem.unauthenticated());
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
      if (auth !== 'required' && auth !== 'none') {
        throw new Error(`${where}: config.auth must be 'required' or 'none'`);
      }
      for (const hook of FORBIDDEN_HOOKS) {
        if ((routeOptions as unknown as Record<string, unknown>)[hook] !== undefined) {
          throw new Error(`${where}: a route may not set ${hook}; authentication runs first`);
        }
      }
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
      const hooks: preValidationAsyncHookHandler[] = auth === 'none' ? [] : [identify, requireAuth];
      if (bodyMethods.has(method) && schema['body'] === undefined) hooks.push(refuseBody);
      routeOptions.preValidation = hooks;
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
    // Scopes below this one inherit the wrapper, so no hook of these kinds can run before
    // authentication.
    const original = (
      child as unknown as {
        addHook: (this: unknown, name: string, ...rest: unknown[]) => unknown;
      }
    ).addHook;
    (child as unknown as { addHook: unknown }).addHook = function (
      this: unknown,
      name: string,
      ...rest: unknown[]
    ) {
      if ((FORBIDDEN_HOOKS as readonly string[]).includes(name)) {
        throw new Error(
          `${feature.name}: a feature may not add the ${name} hook; authentication runs first`,
        );
      }
      return original.call(this, name, ...rest);
    };
    await child.register(feature.routes);
  });
}
