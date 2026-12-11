import swagger from '@fastify/swagger';
import type { FastifyInstance } from 'fastify';
import { jsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Config } from '../operations/index.js';
import type { ApiFeature } from './route-rules.js';
import { API_PREFIX } from './route-rules.js';

/** Registers `@fastify/swagger` in the scope, so that it sees the API routes only. */
export async function registerOpenApi(
  scope: FastifyInstance,
  options: { config: Config; version: string; features: readonly ApiFeature[] },
): Promise<void> {
  const secure = options.config.publicUrl.startsWith('https:');
  await scope.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Shortforge API', version: options.version },
      servers: [{ url: `${options.config.publicUrl}${API_PREFIX}` }],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
          cookieAuth: {
            type: 'apiKey',
            in: 'cookie',
            name: secure ? '__Host-sf_session' : 'sf_session',
          },
        },
      },
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      tags: options.features.map(({ name }) => ({ name })),
    },
    transform: (input) => {
      const result = jsonSchemaTransform(input);
      // Paths are written relative to the server, which already ends in `/api/v1`.
      const url = result.url.startsWith(API_PREFIX)
        ? result.url.slice(API_PREFIX.length)
        : result.url;
      return { ...result, url };
    },
    transformObject: jsonSchemaTransformObject,
  });
}

/** The built-in feature `api`: the OpenAPI document, built on first use and kept. */
export function openapiFeature(): ApiFeature {
  return {
    name: 'api',
    routes: (scope) => {
      let document: { openapi: '3.1.0'; [key: string]: unknown } | undefined;
      scope.get(
        '/openapi.json',
        {
          config: { auth: 'none' },
          schema: {
            summary: 'The OpenAPI description of this API',
            response: { 200: z.looseObject({ openapi: z.literal('3.1.0') }) },
          },
        },
        (_request, reply) => {
          document ??= scope.swagger() as unknown as { openapi: '3.1.0' };
          void reply.type('application/json; charset=utf-8');
          return document;
        },
      );
      return Promise.resolve();
    },
  };
}
