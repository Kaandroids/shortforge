import type { FastifyRequest, RouteOptions } from 'fastify';
import { problem } from '../../shared/problem.js';

interface RecordedRoute {
  method: string;
  pattern: RegExp;
}

const literalCharacters = /[.*+?^${}()|[\]\\]/g;

/**
 * A route path as a regular expression: every regular-expression character of the literal parts
 * is escaped, each `:name` segment matches one segment and a trailing `*` matches the rest.
 */
export function patternOf(url: string): RegExp {
  const parts = url.split('/').map((segment, index, all) => {
    if (segment === '*' && index === all.length - 1) return '.*';
    if (segment.startsWith(':')) return '[^/]+';
    return segment.replace(literalCharacters, '\\$&');
  });
  return new RegExp(`^${parts.join('/')}$`);
}

/** Records the routes of the scope and answers 404 or 405 for what matches none of them. */
export function createRouteIndex(): {
  record(route: Pick<RouteOptions, 'method' | 'url'>): void;
  allowedMethods(path: string): string[];
  handler(request: FastifyRequest): Promise<never>;
} {
  const routes: RecordedRoute[] = [];
  const allowedMethods = (path: string): string[] => [
    ...new Set(routes.filter((route) => route.pattern.test(path)).map((route) => route.method)),
  ];
  return {
    record(route) {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) routes.push({ method, pattern: patternOf(route.url) });
    },
    allowedMethods,
    handler(request) {
      const path = request.url.split('?', 1)[0] ?? '';
      const allow = allowedMethods(path).sort();
      return Promise.reject(
        allow.length > 0 ? problem.methodNotAllowed(allow) : problem.notFound(),
      );
    },
  };
}
