import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { DatabaseCheck } from './operations/index.js';

// A missing file with one of these extensions is a 404, not the app shell.
const staticFile = /\.(js|css|map|png|jpg|svg|ico|webp|woff2?|txt|json)$/i;

export interface AppOptions {
  version: string;
  checkDatabase: DatabaseCheck;
  /** Directory with the built admin app. When missing, `/admin` is not served. */
  webRoot?: string;
  /** The operations logger, so that the server's log lines share its level and format. */
  logger: FastifyBaseLogger;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ loggerInstance: options.logger });

  // Log only the changes of the database state, not every probe.
  let databaseFailing = false;

  app.get('/healthz', async (request, reply) => {
    try {
      await options.checkDatabase();
    } catch (err) {
      if (!databaseFailing) {
        databaseFailing = true;
        const failure = err as { name?: unknown; code?: unknown };
        request.log.warn(
          {
            errorClass: typeof failure?.name === 'string' ? failure.name : 'Error',
            code: failure?.code,
          },
          'database check failed',
        );
      }
      return reply
        .code(503)
        .send({ status: 'unavailable', version: options.version, database: 'unavailable' });
    }
    if (databaseFailing) {
      databaseFailing = false;
      request.log.info('database check recovered');
    }
    return { status: 'ok', version: options.version, database: 'ok' };
  });

  app.get('/', async (_request, reply) => reply.redirect('/admin'));

  const { webRoot } = options;
  if (webRoot !== undefined && existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, prefix: '/admin/' });
    // Client-side routes under /admin fall back to the app shell.
    app.setNotFoundHandler(async (request, reply) => {
      const path = request.url.split('?')[0] ?? '';
      const isAdminRoute = path === '/admin' || path.startsWith('/admin/');
      const lastSegment = path.split('/').pop() ?? '';
      const isFile = path.startsWith('/admin/assets/') || staticFile.test(lastSegment);
      const isRead = request.method === 'GET' || request.method === 'HEAD';
      if (isRead && isAdminRoute && !isFile) {
        return reply.type('text/html; charset=utf-8').sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not Found' });
    });
  }

  return app;
}
