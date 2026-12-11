import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { problem, ProblemError, type FieldError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

/** The most field errors one 400 answer lists. */
export const MAX_ERRORS = 20;

const parts: Record<string, string> = {
  body: 'body',
  querystring: 'query',
  params: 'params',
  headers: 'headers',
};

interface ValidationItem {
  keyword?: string;
  instancePath?: string;
  message?: string;
  params?: { keys?: unknown };
}

/** One entry per failed field, named `<part>.<path>`; Zod's message never carries the input value. */
function validationErrors(error: FastifyError): FieldError[] {
  const part = parts[error.validationContext ?? ''] ?? 'request';
  const items = (error.validation ?? []) as unknown as ValidationItem[];
  return items.flatMap((item) => {
    const path = (item.instancePath ?? '').split('/').filter((segment) => segment !== '');
    const message = item.message ?? t('problem.validation.detail');
    const keys = item.keyword === 'unrecognized_keys' ? item.params?.keys : undefined;
    if (Array.isArray(keys)) {
      // An unknown field is named by its own path, unless the name holds something key-shaped.
      return keys.map((key) =>
        String(key).includes('sf_')
          ? { field: [part, ...path].join('.'), message: t('problem.validation.detail') }
          : { field: [part, ...path, String(key)].join('.'), message },
      );
    }
    return [{ field: [part, ...path].join('.'), message }];
  });
}

function toProblem(error: unknown): ProblemError | undefined {
  if (error instanceof ProblemError) return error;
  if (hasZodFastifySchemaValidationErrors(error)) {
    return problem.validation(validationErrors(error).slice(0, MAX_ERRORS));
  }
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return problem.unsupportedMediaType();
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return problem.payloadTooLarge();
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return problem.validation([{ field: 'body', message: t('api.invalidJson') }]);
    default:
      return undefined;
  }
}

/**
 * The error handler of `/api/v1`. It answers a `ProblemError` and the framework's own client
 * errors, and re-throws everything else to the catch-all of operations.
 */
export function apiErrorHandler(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const answer = toProblem(error);
  if (answer === undefined) throw error;
  for (const [name, value] of Object.entries(answer.headers)) reply.header(name, value);
  return reply
    .code(answer.status)
    .type('application/problem+json; charset=utf-8')
    .send(JSON.stringify(answer.toBody(request.id)));
}
