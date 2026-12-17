import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { problem, ProblemError, problemSlugForStatus } from '../../../shared/problem.js';
import { t } from '../../../shared/strings.js';
import type { Config } from '../config.js';
import { isDatabaseUnavailable } from '../database.js';
import { logRequest } from '../logger.js';
import { renderErrorPage } from './error-page.js';
import { applyResponseHeaders } from './security-headers.js';

/** Requests whose log line has been written by another path than the `onResponse` hook. */
export const loggedRequests = new WeakSet<object>();

function pathOf(url: string): string {
  return url.split('?', 1)[0] ?? '';
}

/** The Problem form applies under `/api/` and to `/healthz`; every other path gets HTML. */
function wantsProblem(url: string): boolean {
  const path = pathOf(url);
  return path.startsWith('/api/') || path === '/healthz';
}

interface Outcome {
  error: ProblemError;
  /** An unexpected error, logged once at `error`. */
  unexpected: boolean;
}

function clientStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  for (const key of ['statusCode', 'status'] as const) {
    const status: unknown = (error as Record<string, unknown>)[key];
    if (typeof status === 'number' && status >= 400 && status <= 499) return status;
  }
  return undefined;
}

function classify(error: unknown): Outcome {
  if (error instanceof ProblemError) return { error, unexpected: false };
  if (isDatabaseUnavailable(error)) return { error: problem.unavailable(), unexpected: true };
  const status = clientStatus(error);
  if (status !== undefined) {
    const slug = problemSlugForStatus(status);
    // A client error without a slug becomes a plain 400, without field errors.
    return {
      error: slug === undefined ? problem.validation([]) : new ProblemError(slug),
      unexpected: false,
    };
  }
  return { error: new ProblemError('server-error'), unexpected: true };
}

/** The HTML 404 and 503 pages of a module that gives its own design; the others stay generic. */
export interface ErrorPages {
  notFound(): string;
  unavailable(requestId: string): string;
}

function htmlPage(status: number, requestId: string, pages: ErrorPages | undefined): string {
  if (pages !== undefined && status === 404) return pages.notFound();
  if (pages !== undefined && status === 503) return pages.unavailable(requestId);
  return renderErrorPage(status, requestId);
}

function send(
  request: FastifyRequest,
  reply: FastifyReply,
  error: ProblemError,
  pages: ErrorPages | undefined,
): FastifyReply {
  for (const [name, value] of Object.entries(error.headers)) reply.header(name, value);
  reply.code(error.status);
  if (wantsProblem(request.url)) {
    const body = error.toBody(request.id);
    // An empty field list is not worth sending.
    if (body.errors?.length === 0) delete body.errors;
    return reply.type('application/problem+json; charset=utf-8').send(JSON.stringify(body));
  }
  // An error page is for one visitor at one moment and is never reused.
  return reply
    .header('Cache-Control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(htmlPage(error.status, request.id, pages));
}

/**
 * Answers any error with the Problem form or the generic page, and logs an unexpected one once.
 * No form carries an exception message, a stack, SQL, a path or a connection detail.
 */
export function respondWithError(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  pages?: ErrorPages,
): FastifyReply {
  const outcome = classify(error);
  if (outcome.unexpected) request.log.error({ err: error }, t('logger.requestFailed'));
  try {
    return send(request, reply, outcome.error, pages);
  } catch (failure) {
    // The answer itself failed. Say nothing about why: a fixed text, and the cause in the log.
    request.log.error({ err: failure }, t('logger.errorHandlerFailed'));
    // Headers copied from the error (such as `Retry-After`) do not belong on the plain answer.
    for (const name of Object.keys(outcome.error.headers)) reply.removeHeader(name);
    return reply.code(500).type('text/plain; charset=utf-8').send(t('error.fallback'));
  }
}

/** The root error handler; with `pages` the HTML 404 and 503 use them. */
export function createErrorHandler(
  pages?: ErrorPages,
): (error: unknown, request: FastifyRequest, reply: FastifyReply) => FastifyReply {
  return (error, request, reply) => respondWithError(request, reply, error, pages);
}

export interface NotFoundOptions {
  /** Serves the admin app shell, or a plain 404 for a missing admin file. */
  shellFallback?: ((request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) | undefined;
  /**
   * Answers every `GET` and `HEAD` that is not under `/admin`, `/api/` or `/healthz`: the short
   * links. There is no wildcard route, so the API's own 404 and 405 answers stay Problems.
   */
  publicPaths?: ((request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) | undefined;
  /** The designed HTML 404 and 503 pages. */
  pages?: ErrorPages | undefined;
}

function isAdminPath(url: string): boolean {
  const path = pathOf(url);
  return path === '/admin' || path.startsWith('/admin/');
}

/** The root not-found handler. */
export function createNotFoundHandler(
  options: NotFoundOptions,
): (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply> {
  return async (request, reply) => {
    const isRead = request.method === 'GET' || request.method === 'HEAD';
    if (isRead && isAdminPath(request.url) && options.shellFallback !== undefined) {
      await options.shellFallback(request, reply);
      return reply;
    }
    if (isRead && options.publicPaths !== undefined && !wantsProblem(request.url)) {
      try {
        await options.publicPaths(request, reply);
        return reply;
      } catch (err) {
        return respondWithError(request, reply, err, options.pages);
      }
    }
    // The form follows the path: Problem Details under /api/, the generic page elsewhere.
    return respondWithError(request, reply, problem.notFound(), options.pages);
  };
}

/**
 * Fastify's bad-URL and constraint errors are built on a separate context that may carry none of
 * the root hooks, so this answers directly: the same responder, the same headers, and the one
 * request log line.
 */
export function createFrameworkErrors(
  config: Pick<Config, 'publicUrl'>,
  pages?: ErrorPages,
): (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => void {
  return (error, request, reply) => {
    applyResponseHeaders(config, request, reply);
    // An answer of the API is for one caller and not to be reused, as in the API scope.
    if (pathOf(request.url).startsWith('/api/')) void reply.header('Cache-Control', 'no-store');
    // With pages, a malformed percent-encoding outside the API looks like any other unknown path.
    const malformedPath = error.code === 'FST_ERR_BAD_URL' && !wantsProblem(request.url);
    respondWithError(
      request,
      reply,
      pages !== undefined && malformedPath ? problem.notFound() : error,
      pages,
    );
    loggedRequests.add(request);
    logRequest({
      request: { method: request.method, is404: true, routeOptions: {}, log: request.log },
      reply,
    });
  };
}
