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
  'signature',
  'username',
  'password',
];

const KEY_FORMAT = /^sf_[A-Za-z0-9_-]{43}$/;

/**
 * `onRequest` hook of the scope: refuses a credential in the query string before authentication
 * runs. The answer names the parameter and never echoes a value.
 */
export function refuseCredentialsInUrl(request: FastifyRequest): Promise<void> {
  const url = request.url;
  const start = url.indexOf('?');
  if (start === -1) return Promise.resolve();
  const hash = url.indexOf('#', start);
  const query = url.slice(start + 1, hash === -1 ? undefined : hash);
  for (const [name, value] of new URLSearchParams(query)) {
    const refusedName = REFUSED_QUERY_NAMES.includes(name.toLowerCase());
    if (refusedName || KEY_FORMAT.test(value)) {
      const field = `query.${refusedName ? name.toLowerCase() : name}`;
      return Promise.reject(
        problem.validation([{ field, message: t('api.notInUrl') }], t('api.credentialsInUrl')),
      );
    }
  }
  return Promise.resolve();
}
