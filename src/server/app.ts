import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { registerAdminStatic, registerRootRedirect, shellFallback } from './admin-static.js';
import {
  createFrameworkErrors,
  registerOperationsHttp,
  type Config,
  type Database,
  type Logger,
} from './operations/index.js';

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
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    trustProxy: config.trustProxy.length === 0 ? false : [...config.trustProxy],
    frameworkErrors: createFrameworkErrors(config),
  });

  const { webRoot } = options;
  const serveAdmin = webRoot !== undefined && existsSync(webRoot);
  registerOperationsHttp(app, {
    config,
    database: options.database,
    version: options.version,
    shellFallback: serveAdmin ? shellFallback : undefined,
  });
  registerRootRedirect(app);
  if (serveAdmin) await registerAdminStatic(app, webRoot);

  return app;
}
