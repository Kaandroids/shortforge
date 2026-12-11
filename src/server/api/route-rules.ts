import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RouteOptions,
  preValidationAsyncHookHandler,
} from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { problem, problemSchema, ProblemError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import type { Config } from '../operations/index.js';
import { REFUSED_QUERY_NAMES } from './credentials-in-url.js';
import { refuseBody } from './no-body.js';
import type { Authenticate } from './auth.js';
import type { Limiters } from './rate-limit.js';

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

/** A route that `routeRules` has checked, kept for the final check at startup. */
export interface CheckedRoute {
  where: string;
  /** The `auth` value that `routeRules` recorded for the route. */
  auth: unknown;
  methods: readonly string[];
  /** Relative to `/api/v1`. */
  path: string;
  options: RouteOptions;
  /** The rate-limit hooks that sit between `identify` and `requireAuth`. */
  limiters: readonly preValidationAsyncHookHandler[];
  identify: preValidationAsyncHookHandler;
  requireAuth: preValidationAsyncHookHandler;
  requireSession: preValidationAsyncHookHandler;
  checkOrigin: preValidationAsyncHookHandler;
  checkOriginIfPresent: preValidationAsyncHookHandler;
}

export interface RouteContext {
  authenticate: Authenticate;
  limiters: Limiters;
  /** `checkOrigin` compares the `Origin` header with `config.publicUrl`. */
  config: Config;
  /** Receives every route that `routeRules` has checked. */
  checked?: CheckedRoute[];
}

export interface ApiFeature {
  /** The OpenAPI tag, for example `links`. */
  name: string;
  /** Paths relative to `/api/v1`, for example `/links`. */
  routes: FastifyPluginAsyncZod;
}

/** Hooks that run before `identify` and `requireAuth`; features may not add them. */
const FORBIDDEN_HOOKS = ['onRequest', 'preParsing', 'preValidation'] as const;

/** Scope hooks a feature may not add: they could run before authentication or reshape routes. */
const FORBIDDEN_SCOPE_HOOKS = [...FORBIDDEN_HOOKS, 'onRoute'] as const;

/** Scope functions a feature may not call: they would change parsing or errors for the scope. */
const FORBIDDEN_SCOPE_CALLS = [
  'addContentTypeParser',
  'removeContentTypeParser',
  'removeAllContentTypeParsers',
  'setErrorHandler',
  'setNotFoundHandler',
] as const;

/** The only keys a route may set in `config`. */
const CONFIG_KEYS: readonly string[] = ['auth', 'limit'];

/** A route may use these methods only; any other would skip the Origin and body checks. */
const ROUTE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** The methods that change state: they carry the Origin check and may carry a body. */
const bodyMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isStrictObject(schema: unknown): boolean {
  return schema instanceof z.ZodObject && schema.def.catchall instanceof z.ZodNever;
}

/** Errors are sent as `application/problem+json`, and the document says so. */
const problemResponse = { content: { 'application/problem+json': { schema: problemSchema } } };

/**
 * A named error response is sent as `application/problem+json`: a bare schema is wrapped, and
 * a response that declares other content types is refused.
 */
function asProblemResponse(where: string, status: string, entry: unknown): unknown {
  if (entry === problemResponse) return entry;
  const content =
    typeof entry === 'object' && entry !== null && !(entry instanceof z.ZodType)
      ? (entry as { content?: unknown }).content
      : undefined;
  if (content === undefined) return { content: { 'application/problem+json': { schema: entry } } };
  const types = typeof content === 'object' && content !== null ? Object.keys(content) : [];
  if (types.length !== 1 || types[0] !== 'application/problem+json') {
    throw new Error(`${where}: the ${status} response must be application/problem+json`);
  }
  return entry;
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

interface Hooks {
  identify: preValidationAsyncHookHandler;
  requireAuth: preValidationAsyncHookHandler;
  requireSession: preValidationAsyncHookHandler;
  checkOrigin: preValidationAsyncHookHandler;
  checkOriginIfPresent: preValidationAsyncHookHandler;
}

function originNotAllowed(): ProblemError {
  return problem.forbidden(t('api.originDetail'), t('api.originTitle'));
}

function createHooks(context: RouteContext): Hooks {
  return {
    async identify(request: FastifyRequest, reply: FastifyReply) {
      try {
        request.auth = await context.authenticate(request, reply);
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
    requireSession(request: FastifyRequest) {
      // Fails closed: only a session passes.
      return request.auth?.via === 'session'
        ? Promise.resolve()
        : Promise.reject(problem.forbidden(t('api.sessionOnly')));
    },
    checkOrigin(request: FastifyRequest) {
      // A key needs no Origin; a session must come from this site's own pages.
      // Fails closed: only a key is exempt.
      if (!bodyMethods.has(request.method) || request.auth?.via === 'key') {
        return Promise.resolve();
      }
      return request.headers.origin === context.config.publicUrl
        ? Promise.resolve()
        : Promise.reject(originNotAllowed());
    },
    checkOriginIfPresent(request: FastifyRequest) {
      // No cookie is used yet, so a missing header passes; a foreign one does not.
      const origin = request.headers.origin;
      if (!bodyMethods.has(request.method) || origin === undefined) return Promise.resolve();
      return origin === context.config.publicUrl
        ? Promise.resolve()
        : Promise.reject(originNotAllowed());
    },
  };
}

/**
 * The `onRoute` hook of one feature: checks every route of it, including the `HEAD` routes that
 * Fastify adds for each `GET`, and installs what the framework guarantees.
 */
export function routeRules(feature: string, context: RouteContext) {
  const { identify, requireAuth, requireSession, checkOrigin, checkOriginIfPresent } =
    createHooks(context);
  return (routeOptions: RouteOptions): void => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const unsupported = methods.filter((method) => !ROUTE_METHODS.has(method));
    if (unsupported.length > 0) {
      throw new Error(
        `${feature}: ${unsupported.join('|')} is not allowed; use GET, HEAD, POST, PUT, PATCH or DELETE`,
      );
    }
    const path = routeOptions.url.startsWith(API_PREFIX)
      ? routeOptions.url.slice(API_PREFIX.length)
      : routeOptions.url;
    const where = `${feature}: ${methods.join('|')} ${path}`;
    const config = (routeOptions.config ??= {});
    const auth = (config.auth ??= 'required');
    if (auth !== 'required' && auth !== 'session' && auth !== 'none') {
      throw new Error(`${where}: config.auth must be 'required', 'session' or 'none'`);
    }
    // First: the rate-limit plugin's own route hook has already added a hook to such a route, and
    // the CORS plugin merges `config.cors` over its own options.
    for (const key of Object.keys(config)) {
      if (key === 'rateLimit') {
        throw new Error(`${where}: use config.limit, not config.rateLimit`);
      }
      if (!CONFIG_KEYS.includes(key)) {
        throw new Error(
          `${where}: config.${key} is not allowed; a route may set only auth and limit`,
        );
      }
    }
    for (const hook of FORBIDDEN_HOOKS) {
      if ((routeOptions as unknown as Record<string, unknown>)[hook] !== undefined) {
        throw new Error(`${where}: a route may not set ${hook}; authentication runs first`);
      }
    }
    const schema = (routeOptions.schema ??= {}) as Record<string, unknown>;
    for (const method of methods) {
      const here = `${feature}: ${method} ${path}`;

      if (typeof schema['summary'] !== 'string' || schema['summary'] === '') {
        throw new Error(`${here}: the route needs schema.summary`);
      }
      if (!hasSuccessResponse(schema['response'])) {
        throw new Error(`${here}: the route needs a 2xx entry in schema.response`);
      }
      // The `HEAD` route of a public `GET` is as public as the `GET`.
      const listed = `${method === 'HEAD' ? 'GET' : method} ${path}`;
      if (auth === 'none' && !(PUBLIC_ROUTES as readonly string[]).includes(listed)) {
        throw new Error(`${here}: auth 'none' is allowed only for the routes of PUBLIC_ROUTES`);
      }
      checkPath(here, path);
      for (const part of ['body', 'querystring'] as const) {
        if (schema[part] !== undefined && !isStrictObject(schema[part])) {
          throw new Error(`${here}: schema.${part} must be a z.strictObject`);
        }
      }
      const query = schema['querystring'];
      if (query instanceof z.ZodObject) {
        for (const name of Object.keys(query.shape)) {
          if (REFUSED_QUERY_NAMES.includes(name.toLowerCase())) {
            throw new Error(`${here}: the query name "${name}" is reserved for credentials`);
          }
        }
      }
    }

    schema['querystring'] ??= z.strictObject({});
    const response = schema['response'] as Record<string, unknown>;
    for (const [status, entry] of Object.entries(response)) {
      if (!/^[45]/.test(status)) continue;
      response[status] = asProblemResponse(where, status, entry);
    }
    response['4xx'] ??= problemResponse;
    response['5xx'] ??= problemResponse;
    schema['tags'] = [feature];
    if (auth === 'none') schema['security'] = [];
    // A key cannot do what a session-only route does, so the document names the cookie alone.
    if (auth === 'session') schema['security'] = [{ cookieAuth: [] }];
    routeOptions.bodyLimit = BODY_LIMIT;

    // The limiters go between `identify` and `requireAuth`; a failed authentication is counted
    // against the address before the 401 is sent.
    const { limiters } = context;
    const own = config.limit === undefined ? [] : limiters.forRoute(methods, path, config.limit);
    const limits = auth === 'none' ? [limiters.public, ...own] : [limiters.caller, ...own];
    const changesState = methods.some((method) => bodyMethods.has(method));
    const hooks = expectedHooks({
      public: auth === 'none',
      session: auth === 'session',
      changesState,
      identify,
      limiters: limits,
      requireAuth,
      requireSession,
      checkOrigin,
      checkOriginIfPresent,
    });
    if (changesState && schema['body'] === undefined) hooks.push(refuseBody);
    routeOptions.preValidation = hooks;
    context.checked?.push({
      where,
      auth,
      methods: [...methods],
      path,
      options: routeOptions,
      identify,
      requireAuth,
      requireSession,
      checkOrigin,
      checkOriginIfPresent,
      limiters: limits,
    });
  };
}

/**
 * The hooks that open `preValidation`, in order. Authentication comes first; the limits count
 * every request before it is refused; the session and Origin steps follow `requireAuth`, so a
 * missing credential is a 401 before any 403.
 */
function expectedHooks(route: {
  public: boolean;
  session: boolean;
  changesState: boolean;
  identify: preValidationAsyncHookHandler;
  limiters: readonly preValidationAsyncHookHandler[];
  requireAuth: preValidationAsyncHookHandler;
  requireSession: preValidationAsyncHookHandler;
  checkOrigin: preValidationAsyncHookHandler;
  checkOriginIfPresent: preValidationAsyncHookHandler;
}): preValidationAsyncHookHandler[] {
  if (route.public) {
    return [...route.limiters, ...(route.changesState ? [route.checkOriginIfPresent] : [])];
  }
  return [
    route.identify,
    ...route.limiters,
    route.requireAuth,
    ...(route.session ? [route.requireSession] : []),
    ...(route.changesState ? [route.checkOrigin] : []),
  ];
}

/**
 * The final check, after every feature has registered. A public route (`routeRules` recorded
 * `auth: 'none'` and its `METHOD path` is public) must start its `preValidation` with its
 * limiters and, when it changes state, the optional Origin check; every other route with
 * `identify`, its limiters, `requireAuth`, `requireSession` (session-only routes) and
 * `checkOrigin` (state-changing routes). No route has a hook that runs before them.
 */
export function verifyRoutes(routes: readonly CheckedRoute[]): void {
  for (const route of routes) {
    const { where, auth, methods, path, options } = route;
    const public_ =
      auth === 'none' &&
      methods.every((method) =>
        (PUBLIC_ROUTES as readonly string[]).includes(
          `${method === 'HEAD' ? 'GET' : method} ${path}`,
        ),
      );
    const record = options as unknown as Record<string, unknown>;
    const pre = record['preValidation'];
    const expected = expectedHooks({
      ...route,
      public: public_,
      session: auth === 'session',
      changesState: methods.some((method) => bodyMethods.has(method)),
    });
    const first = Array.isArray(pre) ? (pre as unknown[]).slice(0, expected.length) : [];
    if (first.length !== expected.length || expected.some((hook, index) => first[index] !== hook)) {
      throw new Error(
        public_
          ? `${where}: the rate limits and the Origin check are not the first preValidation steps`
          : `${where}: authentication is not the first preValidation step`,
      );
    }
    for (const hook of ['onRequest', 'preParsing']) {
      if (record[hook] !== undefined) {
        throw new Error(`${where}: a route may not set ${hook}; authentication runs first`);
      }
    }
  }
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
      if ((FORBIDDEN_SCOPE_HOOKS as readonly string[]).includes(name)) {
        throw new Error(
          `${feature.name}: a feature may not add the ${name} hook; authentication runs first`,
        );
      }
      return original.call(this, name, ...rest);
    };
    for (const call of FORBIDDEN_SCOPE_CALLS) {
      (child as unknown as Record<string, unknown>)[call] = () => {
        throw new Error(`${feature.name}: a feature may not call ${call}`);
      };
    }
    await child.register(feature.routes);
  });
}
