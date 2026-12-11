import cookie from '@fastify/cookie';
import type { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { Config } from '../operations/index.js';
import type { Authenticate } from './auth.js';
import { registerCors } from './cors.js';
import { refuseCredentialsInUrl } from './credentials-in-url.js';
import { apiErrorHandler } from './error-handler.js';
import { createRouteIndex } from './not-found.js';
import { refuseBodyOnRead } from './no-body.js';
import { openapiFeature, registerOpenApi } from './openapi.js';
import { createLimiters } from './rate-limit.js';
import {
  API_PREFIX,
  registerFeature,
  verifyRoutes,
  type ApiFeature,
  type CheckedRoute,
} from './route-rules.js';

export interface ApiOptions {
  authenticate: Authenticate;
  features: ApiFeature[];
  config: Config;
  version: string;
}

/**
 * Registers the `/api/v1` scope: validation and serialisation through Zod, JSON only, the
 * request-level rules, the features with their route rules, 404 and 405, and the error handler.
 * CORS, the rate limits, the credential refusal and the OpenAPI document are installed here too.
 */
export async function registerApi(app: FastifyInstance, options: ApiOptions): Promise<void> {
  await app.register(
    async (scope) => {
      scope.setValidatorCompiler(validatorCompiler);
      scope.setSerializerCompiler(serializerCompiler);
      // Only application/json has a parser: every other type is a 415.
      const jsonParser = scope.getDefaultJsonParser('error', 'error');
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('application/json', { parseAs: 'string' }, jsonParser);

      // Before the features: a child scope takes the handler as it is when it is created.
      scope.setErrorHandler(apiErrorHandler);

      // CORS answers preflights before `limitAddress`, so they are not counted.
      await registerCors(scope, options.config.corsOrigins);
      const limiters = await createLimiters(scope);
      // Parses the session cookie; no secret and no signing.
      await scope.register(cookie);
      scope.decorateRequest('auth', null);
      // Every answer of the API, errors and 404 included, is for one caller and not to be reused.
      scope.addHook('onRequest', (_request, reply, done) => {
        void reply.header('Cache-Control', 'no-store');
        done();
      });
      scope.addHook('onRequest', limiters.address);
      // Before authentication, which runs in the routes' `preValidation`.
      scope.addHook('onRequest', refuseCredentialsInUrl);
      scope.addHook('onRequest', refuseBodyOnRead);

      // After CORS, so that its `OPTIONS *` route is not recorded.
      const routes = createRouteIndex();
      scope.addHook('onRoute', (route) => {
        routes.record(route);
      });

      const features = [openapiFeature(), ...options.features];
      await registerOpenApi(scope, { ...options, features });
      const checked: CheckedRoute[] = [];
      const context = {
        authenticate: options.authenticate,
        limiters,
        checked,
        config: options.config,
      };
      for (const feature of features) {
        await registerFeature(scope, feature, context);
      }

      // Defence in depth: nothing may have changed a route since its rules were applied.
      scope.addHook('onReady', () => {
        verifyRoutes(checked);
      });

      scope.setNotFoundHandler((request) => routes.handler(request));
    },
    { prefix: API_PREFIX },
  );
}
