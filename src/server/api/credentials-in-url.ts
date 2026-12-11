import type { FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

/** Query names no API route may use; compared in lowercase. */
export const REFUSED_QUERY_NAMES: readonly string[] = [
  'api_key',
  'apikey',
  'key',
  'token',
  'access_token',
  'access-token',
  'api-key',
  'signature',
  'username',
  'password',
];

const KEY_FORMAT = /^sf_[A-Za-z0-9_-]{43}$/;
/** A key anywhere in a parameter name, e.g. `x<key>` or a pasted `Bearer <key>`. */
export const KEY_INSIDE = /sf_[A-Za-z0-9_-]{43}/;

/**
 * `onRequest` hook of the scope: refuses a credential in the query string before authentication
 * runs. It checks the query as Fastify parsed it (`request.query`), so the hook and the routes
 * never read two different queries. The answer names the parameter and never echoes a value; a
 * parameter name that contains a key is refused and reported as `query` alone. It relies on the
 * default query parser, which gives only strings and arrays of strings.
 */
export function refuseCredentialsInUrl(request: FastifyRequest): Promise<void> {
  const query = request.query as Record<string, unknown> | undefined;
  for (const [name, raw] of Object.entries(query ?? {})) {
    const lower = name.toLowerCase();
    let field: string | undefined;
    if (KEY_INSIDE.test(name)) field = 'query';
    else if (REFUSED_QUERY_NAMES.includes(lower)) field = `query.${lower}`;
    else {
      const values = Array.isArray(raw) ? raw : [raw];
      if (values.some((value) => typeof value === 'string' && KEY_FORMAT.test(value))) {
        field = `query.${name}`;
      }
    }
    if (field !== undefined) {
      return Promise.reject(
        problem.validation([{ field, message: t('api.notInUrl') }], t('api.credentialsInUrl')),
      );
    }
  }
  return Promise.resolve();
}
