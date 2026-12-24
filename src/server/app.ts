import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { BODY_LIMIT, registerApi, type ApiFeature, type Authenticate } from './api/index.js';
import { appFiles, isShellPath, registerAdminStatic, shellFallback } from './links/index.js';
import {
  createFrameworkErrors,
  registerOperationsHttp,
  registerSetupRedirect,
  type Config,
  type Database,
  type Logger,
} from './operations/index.js';
import type { Redirect } from './redirect/index.js';

export interface AppOptions {
  config: Config;
  /** Given to Fastify as its logger, so that the server's lines share its level and format. */
  logger: Logger;
  /** Used by `/healthz`. */
  database: Pick<Database, 'check'>;
  /** Shown by `/healthz`. */
  version: string;
  /** Directory with the built admin app. When missing, `/admin` is not served. */
  webRoot?: string;
  /** Identifies the caller of an authenticated API route. */
  authenticate: Authenticate;
  /** The API features, in registration order. */
  features: ApiFeature[];
  /** True while no user exists: `/admin` pages then go to the setup screen. Unset: no redirect. */
  setupRequired?: () => Promise<boolean>;
  /** Answers the public paths (short links). Unset: they get the generic 404 page. */
  redirect?: Redirect;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const logger: FastifyBaseLogger = options.logger;
  const app: FastifyInstance = Fastify({
    loggerInstance: logger,
    // The same two settings as the options `disableRequestLogging` and `requestIdLogLabel`,
    // which Fastify has deprecated in favour of the log controller.
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    // A slow client cannot hold a connection open for long. These limits are the application's
    // own and independent of Caddy's `read_body`.
    requestTimeout: 30_000,
    connectionTimeout: 60_000,
    // Longer than the idle timeout of any proxy in front (Caddy keeps connections for 60 s), so
    // that the proxy, not the application, closes an idle connection; the other order makes a
    // proxy reuse a connection that has just been closed, and a POST fails with a 502.
    keepAliveTimeout: 75_000,
    http: { headersTimeout: 30_000 },
    // The API routes' limit for every other path too, so that an unknown path (whose 404 handler
    // still parses a body) never reads more than 64 KiB instead of Fastify's 1 MiB default.
    bodyLimit: BODY_LIMIT,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    trustProxy: config.trustProxy.length === 0 ? false : [...config.trustProxy],
    frameworkErrors: createFrameworkErrors(config, options.redirect?.pages),
  });

  const { webRoot } = options;
  const serveAdmin = webRoot !== undefined && existsSync(webRoot);
  registerOperationsHttp(app, {
    config,
    database: options.database,
    version: options.version,
    shellFallback: serveAdmin ? shellFallback : undefined,
    publicPaths: options.redirect?.handlePublicPath,
    pages: options.redirect?.pages,
  });
  if (options.setupRequired !== undefined) {
    registerSetupRedirect(app, { setupRequired: options.setupRequired, isShellPath });
  }
  options.redirect?.registerRoutes(app, { appFiles: serveAdmin ? appFiles : undefined });
  if (serveAdmin) await registerAdminStatic(app, webRoot);

  await registerApi(app, {
    authenticate: options.authenticate,
    features: options.features,
    config,
    version: options.version,
  });

  return app;
}
