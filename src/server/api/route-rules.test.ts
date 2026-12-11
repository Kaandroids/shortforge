import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { problem } from '../../shared/problem.js';
import type { RouteOptions } from 'fastify';
import { buildTestApp } from '../test/app.js';
import type { ApiFeature } from './index.js';
import { PUBLIC_ROUTES } from './index.js';
import { verifyRoutes, type CheckedRoute } from './route-rules.js';

const ok = { 200: z.object({ ok: z.boolean() }) };

/** Registers one route in a feature and returns the error that building the app raises, if any. */
async function registrationError(
  method: 'get' | 'post' | 'delete',
  url: string,
  options: Record<string, unknown>,
): Promise<string | undefined> {
  const feature: ApiFeature = {
    name: 'rules',
    // Inside a promise, so that a refusal at registration rejects `ready()`.
    routes: (scope) =>
      Promise.resolve().then(() => {
        (scope as unknown as Record<string, (...args: unknown[]) => void>)[method]?.(
          url,
          { schema: { summary: 'Rule', response: ok }, ...options },
          () => ({ ok: true }),
        );
      }),
  };
  try {
    const { app } = await buildTestApp({ features: [feature] });
    await app.ready();
    await app.close();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('route rules', () => {
  it('accepts a route that follows every rule', async () => {
    expect(await registrationError('get', '/fine', {})).toBeUndefined();
  });

  it('refuses a route without a summary', async () => {
    expect(await registrationError('get', '/x', { schema: { response: ok } })).toMatch(/summary/);
  });

  it('refuses a route without a 2xx response', async () => {
    const schema = { summary: 'S', response: { 404: z.object({}) } };
    expect(await registrationError('get', '/x', { schema })).toMatch(/2xx/);
  });

  it('refuses a named error response in another content type', async () => {
    const schema = {
      summary: 'S',
      response: { ...ok, 404: { content: { 'application/json': { schema: z.object({}) } } } },
    };
    expect(await registrationError('get', '/x', { schema })).toMatch(/problem\+json/);
  });

  it('refuses a body schema that is not strict', async () => {
    const schema = { summary: 'S', response: ok, body: z.object({ a: z.string() }) };
    expect(await registrationError('post', '/x', { schema })).toMatch(/strictObject/);
  });

  it('refuses a query schema that is not strict', async () => {
    const schema = { summary: 'S', response: ok, querystring: z.object({ a: z.string() }) };
    expect(await registrationError('get', '/x', { schema })).toMatch(/strictObject/);
  });

  it.each(['key', 'Token', 'username', 'api_key'])(
    'refuses the reserved query name %s',
    async (name) => {
      const schema = {
        summary: 'S',
        response: ok,
        querystring: z.strictObject({ [name]: z.string() }),
      };
      expect(await registrationError('get', '/x', { schema })).toMatch(/reserved for credentials/);
    },
  );

  it('refuses config.rateLimit', async () => {
    expect(await registrationError('get', '/x', { config: { rateLimit: { max: 1 } } })).toMatch(
      /config\.limit/,
    );
  });

  it('refuses config.cors', async () => {
    const error = await registrationError('get', '/x', {
      config: { cors: { origin: true, credentials: true } },
    });
    expect(error).toMatch(/config\.cors is not allowed/);
  });

  it('refuses an unknown config key', async () => {
    expect(await registrationError('get', '/x', { config: { other: 1 } })).toMatch(
      /config\.other is not allowed/,
    );
  });

  it.each(['/things/:id(\\d+)', '/things/:a-:b', '/things/file.:ext'])(
    'refuses the path %s',
    async (url) => {
      expect(await registrationError('get', url, {})).toMatch(/path may use only/);
    },
  );

  it('refuses auth none outside the public list', async () => {
    expect(await registrationError('get', '/private', { config: { auth: 'none' } })).toMatch(
      /PUBLIC_ROUTES/,
    );
  });

  it('refuses auth none on a listed path with another method', async () => {
    expect(await registrationError('post', '/site', { config: { auth: 'none' } })).toMatch(
      /PUBLIC_ROUTES/,
    );
  });

  it('allows auth none on every listed route', async () => {
    // `GET /openapi.json` is the built-in route of the `api` feature.
    for (const entry of PUBLIC_ROUTES.filter((route) => route !== 'GET /openapi.json')) {
      const [method, url] = entry.split(' ') as ['GET' | 'POST', string];
      expect(
        await registrationError(method.toLowerCase() as 'get' | 'post', url, {
          config: { auth: 'none' },
        }),
      ).toBeUndefined();
    }
  });

  it('refuses an auth value other than required, session or none', async () => {
    expect(await registrationError('get', '/x', { config: { auth: 'admin' as never } })).toMatch(
      /config\.auth/,
    );
  });

  it.each(['OPTIONS', 'TRACE', 'QUERY'])('refuses the method %s', async (method) => {
    const feature: ApiFeature = {
      name: 'rules',
      routes: (scope) =>
        Promise.resolve().then(() => {
          scope.route({
            method,
            url: '/x',
            schema: { summary: 'Rule', response: ok },
            handler: () => ({ ok: true }),
          });
        }),
    };
    await expect(buildTestApp({ features: [feature] })).rejects.toThrow(/is not allowed/);
  });

  it('refuses a route registered for all methods', async () => {
    const feature: ApiFeature = {
      name: 'rules',
      routes: (scope) =>
        Promise.resolve().then(() => {
          scope.all('/x', { schema: { summary: 'Rule', response: ok } }, () => ({ ok: true }));
        }),
    };
    await expect(buildTestApp({ features: [feature] })).rejects.toThrow(/is not allowed/);
  });

  it('accepts auth session', async () => {
    expect(await registrationError('post', '/x', { config: { auth: 'session' } })).toBeUndefined();
  });

  it.each(['onRequest', 'preParsing', 'preValidation'])(
    'refuses a route that sets its own %s',
    async (hook) => {
      expect(await registrationError('get', '/x', { [hook]: () => Promise.resolve() })).toMatch(
        /may not set/,
      );
    },
  );

  it.each(['onRequest', 'preParsing', 'preValidation'])(
    'refuses a feature that adds a %s hook to its scope',
    async (hook) => {
      const feature: ApiFeature = {
        name: 'hooky',
        routes: (scope) =>
          Promise.resolve().then(() => {
            (scope.addHook as (name: string, handler: () => void) => void)(hook, () => undefined);
          }),
      };
      await expect(buildTestApp({ features: [feature] })).rejects.toThrow(/may not add/);
    },
  );

  it('refuses a feature that adds an onRoute hook to its scope', async () => {
    const feature: ApiFeature = {
      name: 'hooky',
      routes: (scope) =>
        Promise.resolve().then(() => {
          scope.addHook('onRoute', () => undefined);
        }),
    };
    await expect(buildTestApp({ features: [feature] })).rejects.toThrow(/may not add the onRoute/);
  });

  it.each([
    'addContentTypeParser',
    'removeContentTypeParser',
    'removeAllContentTypeParsers',
    'setErrorHandler',
    'setNotFoundHandler',
  ])('refuses a feature that calls %s', async (call) => {
    const feature: ApiFeature = {
      name: 'callers',
      routes: (scope) =>
        Promise.resolve().then(() => {
          (scope as unknown as Record<string, () => void>)[call]?.();
        }),
    };
    await expect(buildTestApp({ features: [feature] })).rejects.toThrow(
      new RegExp(`may not call ${call}`),
    );
  });

  it('registers a route with several methods and enforces auth on each', async () => {
    const feature: ApiFeature = {
      name: 'multi',
      routes: (scope) =>
        Promise.resolve().then(() => {
          scope.route({
            method: ['GET', 'POST'],
            url: '/multi',
            schema: { summary: 'Multi', response: ok },
            handler: () => ({ ok: true }),
          });
        }),
    };
    const { app } = await buildTestApp({
      features: [feature],
      authenticate: () => Promise.reject(problem.unauthenticated()),
    });
    await app.ready();
    for (const method of ['GET', 'POST'] as const) {
      const res = await app.inject({ method, url: '/api/v1/multi' });
      expect(res.statusCode).toBe(401);
    }
    const body = await app.inject({
      method: 'POST',
      url: '/api/v1/multi',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(body.statusCode).toBe(401);
    await app.close();
  });

  describe('the final check', () => {
    const identify = () => Promise.resolve();
    const requireAuth = () => Promise.resolve();
    const requireSession = () => Promise.resolve();
    const checkOrigin = () => Promise.resolve();
    const checkOriginIfPresent = () => Promise.resolve();
    const limiter = () => Promise.resolve();
    const route = (
      extra: Record<string, unknown>,
      recorded: Partial<CheckedRoute> = {},
    ): CheckedRoute => ({
      where: 'x: GET /x',
      auth: 'required',
      methods: ['GET'],
      path: '/x',
      identify,
      requireAuth,
      requireSession,
      checkOrigin,
      checkOriginIfPresent,
      limiters: [limiter],
      options: {
        config: { auth: 'required' },
        preValidation: [identify, limiter, requireAuth],
        ...extra,
      } as unknown as RouteOptions,
      ...recorded,
    });

    it('accepts a route that starts with identify, its limiters and requireAuth', () => {
      expect(() => {
        verifyRoutes([route({})]);
      }).not.toThrow();
    });

    it('fails a route whose preValidation was altered', () => {
      expect(() => {
        verifyRoutes([route({ preValidation: [requireAuth, limiter, identify] })]);
      }).toThrow(/first preValidation/);
      expect(() => {
        verifyRoutes([route({ preValidation: [identify, requireAuth, limiter] })]);
      }).toThrow(/first preValidation/);
      expect(() => {
        verifyRoutes([route({ preValidation: [] })]);
      }).toThrow(/first preValidation/);
    });

    it('requires requireSession on a session-only route', () => {
      const ordinary = { auth: 'session' };
      expect(() => {
        verifyRoutes([
          route({ preValidation: [identify, limiter, requireAuth, requireSession] }, ordinary),
        ]);
      }).not.toThrow();
      expect(() => {
        verifyRoutes([route({}, ordinary)]);
      }).toThrow(/first preValidation/);
    });

    it('requires checkOrigin on a state-changing route', () => {
      const post = { methods: ['POST'] };
      expect(() => {
        verifyRoutes([
          route({ preValidation: [identify, limiter, requireAuth, checkOrigin] }, post),
        ]);
      }).not.toThrow();
      expect(() => {
        verifyRoutes([route({}, post)]);
      }).toThrow(/first preValidation/);
    });

    it('requires the session step before the Origin step on a session-only POST', () => {
      const recorded = { auth: 'session', methods: ['PATCH'] };
      const steps = [identify, limiter, requireAuth, requireSession, checkOrigin];
      expect(() => {
        verifyRoutes([route({ preValidation: steps }, recorded)]);
      }).not.toThrow();
      expect(() => {
        verifyRoutes([route({ preValidation: steps.filter((s) => s !== checkOrigin) }, recorded)]);
      }).toThrow(/first preValidation/);
      expect(() => {
        verifyRoutes([
          route({ preValidation: steps.filter((s) => s !== requireSession) }, recorded),
        ]);
      }).toThrow(/first preValidation/);
    });

    it('requires the optional Origin check on a state-changing public route', () => {
      const publicPost = { auth: 'none', methods: ['POST'], path: '/session', limiters: [] };
      expect(() => {
        verifyRoutes([route({ preValidation: [checkOriginIfPresent] }, publicPost)]);
      }).not.toThrow();
      expect(() => {
        verifyRoutes([route({ preValidation: [] }, publicPost)]);
      }).toThrow(/first preValidation/);
    });

    it.each(['onRequest', 'preParsing'])('fails a route that gained %s', (hook) => {
      expect(() => {
        verifyRoutes([route({ [hook]: [() => undefined] })]);
      }).toThrow(/may not set/);
    });

    it('accepts a route recorded as public and listed that starts with its limiters', () => {
      expect(() => {
        verifyRoutes([
          route(
            { preValidation: [] },
            { auth: 'none', methods: ['GET', 'HEAD'], path: '/site', limiters: [] },
          ),
        ]);
      }).not.toThrow();
    });

    it('fails a public route whose limiter was removed after registration', () => {
      expect(() => {
        verifyRoutes([
          route(
            { preValidation: [] },
            { auth: 'none', methods: ['GET', 'HEAD'], path: '/site', limiters: [limiter] },
          ),
        ]);
      }).toThrow(/first preValidation/);
    });

    it('fails a public route that gained an onRequest hook', () => {
      expect(() => {
        verifyRoutes([
          route(
            { preValidation: [limiter], onRequest: [() => undefined] },
            { auth: 'none', methods: ['GET', 'HEAD'], path: '/site', limiters: [limiter] },
          ),
        ]);
      }).toThrow(/may not set onRequest/);
    });

    it('uses the recorded auth, not the one in the options now', () => {
      expect(() => {
        verifyRoutes([route({ config: { auth: 'none' }, preValidation: [] }, { path: '/site' })]);
      }).toThrow(/first preValidation/);
    });

    it('checks a route recorded as public that is not listed', () => {
      expect(() => {
        verifyRoutes([route({ preValidation: [] }, { auth: 'none', path: '/private' })]);
      }).toThrow(/first preValidation/);
      expect(() => {
        verifyRoutes([
          route({ preValidation: [] }, { auth: 'none', methods: ['POST'], path: '/site' }),
        ]);
      }).toThrow(/first preValidation/);
    });
  });

  it('keeps the list of public routes as agreed', () => {
    expect([...PUBLIC_ROUTES]).toEqual([
      'POST /session',
      'GET /setup',
      'POST /setup',
      'GET /site',
      'GET /openapi.json',
      'GET /public/stats/:keyword',
    ]);
  });
});
