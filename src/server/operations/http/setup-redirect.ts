import type { FastifyInstance } from 'fastify';
import { requestPath } from './security-headers.js';

export interface SetupRedirectOptions {
  /** True while no user exists. */
  setupRequired: () => Promise<boolean>;
  /** True for a path that the admin app's shell would serve, not a static file. */
  isShellPath: (path: string) => boolean;
}

/**
 * While no user exists, a page load under `/admin` goes to the setup screen. The path is decoded
 * as the security headers decode it; one that cannot be decoded is left to the catch-all.
 */
export function registerSetupRedirect(app: FastifyInstance, options: SetupRedirectOptions): void {
  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return;
    const path = requestPath(request.url);
    if (path === undefined) return;
    if (path !== '/admin' && !path.startsWith('/admin/')) return;
    if (path === '/admin/setup' || path === '/admin/setup/') return;
    if (!options.isShellPath(path)) return;
    if (!(await options.setupRequired())) return;
    return reply
      .code(302)
      .header('Location', '/admin/setup')
      .header('Cache-Control', 'no-store')
      .send();
  });
}
