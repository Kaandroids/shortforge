import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requestPath } from '../operations/index.js';

// A missing file with one of these extensions is a 404, not the app shell.
const staticFile = /\.(js|css|map|png|jpg|svg|ico|webp|woff2?|txt|json)$/i;

/** True for a path the app shell answers: not under `/admin/assets/` and without a file extension. */
export function isShellPath(path: string): boolean {
  const lastSegment = path.split('/').pop() ?? '';
  return !(path.startsWith('/admin/assets/') || staticFile.test(lastSegment));
}

/** Sends a file of the built admin app, for the fixed answers of the redirect module. */
export interface AppFiles {
  /** Sends `file` with the given `Cache-Control`; fastify-static's own header is off. */
  send(
    reply: FastifyReply,
    file: 'index.html' | 'favicon.ico',
    cacheControl: string,
  ): Promise<void>;
}

export const appFiles: AppFiles = {
  async send(reply, file, cacheControl) {
    await reply.header('Cache-Control', cacheControl).sendFile(file, { cacheControl: false });
  },
};

/** Serves the built admin app under `/admin`. The files come from `webRoot`. */
export async function registerAdminStatic(app: FastifyInstance, webRoot: string): Promise<void> {
  await app.register(fastifyStatic, { root: webRoot, prefix: '/admin/' });
}

/**
 * Called by the root not-found handler for a `GET` or `HEAD` under `/admin`: the app shell for a
 * client-side route, a plain 404 for a missing file.
 */
export async function shellFallback(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  // The decoded path, as the setup redirect and the security headers read it.
  const path = requestPath(request.url) ?? request.url.split('?', 1)[0] ?? '';
  if (!isShellPath(path)) {
    await reply.code(404).type('text/plain; charset=utf-8').send('Not Found');
    return;
  }
  await reply.type('text/html; charset=utf-8').sendFile('index.html');
}
