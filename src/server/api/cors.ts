import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';

/**
 * Registers CORS for the scope, for exactly the listed origins. Nothing is registered when the
 * list is empty, so no answer then carries a CORS header or `Vary: Origin`. Credentials are
 * never allowed, and `*` cannot be configured.
 */
export async function registerCors(
  scope: FastifyInstance,
  origins: readonly string[],
): Promise<void> {
  if (origins.length === 0) return;
  await scope.register(cors, {
    origin: (origin, callback) => {
      callback(null, origin !== undefined && origins.includes(origin));
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
    credentials: false,
    maxAge: 600,
    optionsSuccessStatus: 204,
    // An OPTIONS request that is no preflight falls through to the 404/405 handler.
    strictPreflight: false,
    hideOptionsRoute: true,
  });
}
