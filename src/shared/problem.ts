import { z } from 'zod';
import { t, type StringKey } from './strings.js';

/** The complete list of Problem Details types and the HTTP status of each. */
export const PROBLEM_SLUGS = {
  validation: 400,
  unauthenticated: 401,
  forbidden: 403,
  'not-found': 404,
  'method-not-allowed': 405,
  conflict: 409,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'rate-limited': 429,
  'server-error': 500,
  unavailable: 503,
} as const;

export type ProblemSlug = keyof typeof PROBLEM_SLUGS;

/** The slug of an HTTP status, when it has one. */
export function problemSlugForStatus(status: number): ProblemSlug | undefined {
  return (Object.keys(PROBLEM_SLUGS) as ProblemSlug[]).find(
    (slug) => PROBLEM_SLUGS[slug] === status,
  );
}

export const problemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
    requestId: z.string(),
    errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
    retryAfter: z.number().int().optional(),
  })
  .meta({ id: 'Problem' });

export type Problem = z.infer<typeof problemSchema>;
export interface FieldError {
  field: string;
  message: string;
}

interface ProblemInit {
  title?: string | undefined;
  detail?: string | undefined;
  errors?: FieldError[] | undefined;
  retryAfter?: number | undefined;
  headers?: Record<string, string> | undefined;
}

/** An error that answers with its own Problem Details; the only error that carries a message to the caller. */
export class ProblemError extends Error {
  readonly slug: ProblemSlug;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly errors: FieldError[] | undefined;
  readonly retryAfter: number | undefined;
  readonly headers: Record<string, string>;

  constructor(slug: ProblemSlug, init: ProblemInit = {}) {
    const title = init.title ?? t(`problem.${slug}.title` as StringKey);
    const detail = init.detail ?? t(`problem.${slug}.detail` as StringKey);
    super(detail);
    this.name = 'ProblemError';
    this.slug = slug;
    this.status = PROBLEM_SLUGS[slug];
    this.title = title;
    this.detail = detail;
    this.errors = init.errors;
    this.retryAfter = init.retryAfter;
    this.headers = init.headers ?? {};
  }

  /** The response body for the request with this id. */
  toBody(requestId: string): Problem {
    return {
      type: `urn:shortforge:problem:${this.slug}`,
      title: this.title,
      status: this.status,
      detail: this.detail,
      requestId,
      ...(this.errors === undefined ? {} : { errors: this.errors }),
      ...(this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter }),
    };
  }
}

export const problem = {
  validation: (errors: FieldError[], detail?: string): ProblemError =>
    new ProblemError('validation', { errors, detail }),
  unauthenticated: (title?: string): ProblemError =>
    new ProblemError('unauthenticated', { title, headers: { 'WWW-Authenticate': 'Bearer' } }),
  forbidden: (detail: string): ProblemError => new ProblemError('forbidden', { detail }),
  notFound: (detail?: string): ProblemError => new ProblemError('not-found', { detail }),
  methodNotAllowed: (allow: string[]): ProblemError =>
    new ProblemError('method-not-allowed', { headers: { Allow: allow.join(', ') } }),
  conflict: (field?: string, message?: string): ProblemError =>
    new ProblemError('conflict', {
      errors: field === undefined ? undefined : [{ field, message: message ?? '' }],
    }),
  payloadTooLarge: (): ProblemError => new ProblemError('payload-too-large'),
  unsupportedMediaType: (): ProblemError => new ProblemError('unsupported-media-type'),
  rateLimited: (retryAfterSeconds: number): ProblemError =>
    new ProblemError('rate-limited', {
      retryAfter: retryAfterSeconds,
      headers: { 'Retry-After': String(retryAfterSeconds) },
    }),
  unavailable: (detail?: string): ProblemError => new ProblemError('unavailable', { detail }),
};
