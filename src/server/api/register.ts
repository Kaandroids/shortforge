import type { FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { Config } from '../operations/index.js';
import type { Authenticate } from './auth.js';
import { apiErrorHandler } from './error-handler.js';
import { createRouteIndex } from './not-found.js';
import { refuseBodyOnRead } from './no-body.js';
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
 * CORS, the rate limits, the credential refusal and the OpenAPI document belong to later issues
 * and are installed at the marked places.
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

      scope.decorateRequest('auth', null);
      // Before the features: a child scope takes the handler as it is when it is created.
      scope.setErrorHandler(apiErrorHandler);

      // Here: CORS, the rate-limit plugin with `limitAddress`, and the credential refusal.
      scope.addHook('onRequest', refuseBodyOnRead);

      const routes = createRouteIndex();
      scope.addHook('onRoute', (route) => {
        routes.record(route);
      });

      // Here: @fastify/swagger and the built-in feature with GET /openapi.json.
      const checked: CheckedRoute[] = [];
      const context = { authenticate: options.authenticate, checked };
      for (const feature of options.features) {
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
