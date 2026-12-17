import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { Database } from '../database.js';
import { logRequest } from '../logger.js';
import {
  createNotFoundHandler,
  createErrorHandler,
  loggedRequests,
  type NotFoundOptions,
} from './errors.js';
import { registerHealth } from './health.js';
import { applyResponseHeaders } from './security-headers.js';

export interface OperationsHttpOptions extends NotFoundOptions {
  config: Config;
  database: Pick<Database, 'check'>;
  version: string;
}

/**
 * Registers the root hooks, the error and not-found handlers and `/healthz`. It is called with
 * the root instance, never through `register`, so that everything here covers every scope.
 */
export function registerOperationsHttp(app: FastifyInstance, options: OperationsHttpOptions): void {
  app.addHook('onSend', (request, reply, payload, done) => {
    applyResponseHeaders(options.config, request, reply);
    done(null, payload);
  });
  app.addHook('onResponse', (request, reply, done) => {
    if (!loggedRequests.has(request)) logRequest({ request, reply });
    done();
  });
  app.setErrorHandler(createErrorHandler(options.pages));
  app.setNotFoundHandler(
    createNotFoundHandler({
      shellFallback: options.shellFallback,
      publicPaths: options.publicPaths,
      pages: options.pages,
    }),
  );
  registerHealth(app, options);
}
