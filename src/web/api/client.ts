import type { z } from 'zod';
import {
  problemSchema,
  PROBLEM_SLUGS,
  problemSlugForStatus,
  type FieldError,
  type ProblemSlug,
} from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

const API_ROOT = '/api/v1';
const PROBLEM_TYPE_PREFIX = 'urn:shortforge:problem:';

/** An error answer of the API, or a failure to reach it (`status` 0, `slug` "network"). */
export class ApiError extends Error {
  readonly status: number;
  readonly slug: ProblemSlug | 'network';
  readonly title: string;
  readonly detail: string;
  readonly errors: FieldError[];
  readonly retryAfter: number | undefined;
  readonly requestId: string | undefined;

  constructor(init: {
    status: number;
    slug: ProblemSlug | 'network';
    title: string;
    detail: string;
    errors?: FieldError[] | undefined;
    retryAfter?: number | undefined;
    requestId?: string | undefined;
  }) {
    super(init.detail);
    this.name = 'ApiError';
    this.status = init.status;
    this.slug = init.slug;
    this.title = init.title;
    this.detail = init.detail;
    this.errors = init.errors ?? [];
    this.retryAfter = init.retryAfter;
    this.requestId = init.requestId;
  }

  /** The messages of the field errors by form field name: the `body.` and `query.` prefixes are dropped. */
  fieldErrors(): Record<string, string> {
    const byField: Record<string, string> = {};
    for (const { field, message } of this.errors) {
      const name = field.replace(/^(body|query)\./, '');
      byField[name] ??= message;
    }
    return byField;
  }
}

/** The error as an `ApiError`: anything else that was thrown becomes a generic 500. */
export function asApiError(caught: unknown): ApiError {
  return caught instanceof ApiError
    ? caught
    : new ApiError({
        status: 500,
        slug: 'server-error',
        title: t('problem.server-error.title'),
        detail: t('problem.server-error.detail'),
      });
}

export type Unauthenticated = () => void;

let onUnauthenticated: Unauthenticated | undefined;

/** Sets what happens on a 401: the app sends the browser to the login route, through the router. */
export function setOnUnauthenticated(handler: Unauthenticated | undefined): void {
  onUnauthenticated = handler;
}

export interface ApiOptions<T> {
  body?: unknown;
  /** Parses a success answer; without it the answer has no body (204) and the result is `undefined`. */
  schema?: z.ZodType<T>;
  /** `'throw'`: a 401 is an ordinary error (the sign-in form and sign-out), not a lost session. */
  on401?: 'throw';
  /** Called with the status of a success answer, for a caller that tells 200 from 201. */
  onStatus?: (status: number) => void;
}

function genericServerError(status: number, requestId: string | undefined): ApiError {
  return new ApiError({
    status,
    slug: 'server-error',
    title: t('problem.server-error.title'),
    detail: t('problem.server-error.detail'),
    requestId,
  });
}

async function readError(response: Response): Promise<ApiError> {
  const requestId = response.headers.get('X-Request-Id') ?? undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return genericServerError(response.status, requestId);
  }
  const parsed = problemSchema.safeParse(body);
  if (!parsed.success) return genericServerError(response.status, requestId);
  const problem = parsed.data;
  const typed = problem.type.startsWith(PROBLEM_TYPE_PREFIX)
    ? problem.type.slice(PROBLEM_TYPE_PREFIX.length)
    : undefined;
  // A type this app does not know falls back to the one of the status.
  const slug: ProblemSlug =
    typed !== undefined && Object.hasOwn(PROBLEM_SLUGS, typed)
      ? (typed as ProblemSlug)
      : (problemSlugForStatus(response.status) ?? 'server-error');
  const header = Number(response.headers.get('Retry-After'));
  return new ApiError({
    status: response.status,
    slug,
    title: problem.title,
    detail: problem.detail,
    errors: problem.errors,
    retryAfter: problem.retryAfter ?? (Number.isInteger(header) && header > 0 ? header : undefined),
    requestId: problem.requestId,
  });
}

/**
 * Calls `/api/v1` with the session cookie and JSON. A success is parsed with `schema`; any other
 * answer becomes an `ApiError`. A 401 first calls the handler set with `setOnUnauthenticated`.
 */
export async function api<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options: ApiOptions<T> & { schema: z.ZodType<T> },
): Promise<T>;
export async function api(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options?: Omit<ApiOptions<never>, 'schema'>,
): Promise<undefined>;
export async function api<T>(
  method: string,
  path: string,
  options: ApiOptions<T> = {},
): Promise<T | undefined> {
  const { body, schema, on401, onStatus } = options;
  let response: Response;
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError({
      status: 0,
      slug: 'network',
      title: t('web.networkError.title'),
      detail: t('web.networkError.detail'),
    });
  }
  if (!response.ok) {
    const error = await readError(response);
    if (response.status === 401 && on401 !== 'throw') onUnauthenticated?.();
    throw error;
  }
  onStatus?.(response.status);
  if (response.status === 204 || schema === undefined) return undefined;
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw genericServerError(response.status, response.headers.get('X-Request-Id') ?? undefined);
  }
  return parsed.data;
}
