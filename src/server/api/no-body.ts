import type { FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

function bodyNotAccepted() {
  return problem.validation([{ field: 'body', message: t('api.bodyNotAccepted') }]);
}

/**
 * `onRequest` hook of the scope: Fastify does not parse a body on `GET` and `HEAD`, so without
 * this the body would be ignored silently. Runs before parsing and on every path of the scope.
 */
export function refuseBodyOnRead(request: FastifyRequest): Promise<void> {
  if (request.method === 'GET' || request.method === 'HEAD') {
    const length = Number(request.headers['content-length'] ?? 0);
    if (length > 0 || request.headers['transfer-encoding'] !== undefined) {
      return Promise.reject(bodyNotAccepted());
    }
  }
  return Promise.resolve();
}

/** `preValidation` hook of a `POST`, `PUT`, `PATCH` or `DELETE` route without a body schema. */
export function refuseBody(request: FastifyRequest): Promise<void> {
  return request.body === undefined ? Promise.resolve() : Promise.reject(bodyNotAccepted());
}
