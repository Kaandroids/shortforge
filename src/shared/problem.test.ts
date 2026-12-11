import { describe, expect, it } from 'vitest';
import {
  PROBLEM_SLUGS,
  prefixFields,
  problem,
  problemSchema,
  problemSlugForStatus,
} from './problem.js';

describe('problem', () => {
  it('lists the eleven slugs', () => {
    expect(Object.keys(PROBLEM_SLUGS)).toHaveLength(11);
  });

  it.each([
    [400, 'validation'],
    [404, 'not-found'],
    [429, 'rate-limited'],
    [503, 'unavailable'],
    [418, undefined],
  ])('maps status %i to %s', (status, slug) => {
    expect(problemSlugForStatus(status)).toBe(slug);
  });

  it('builds a body that matches the schema, with the URN type and the request id', () => {
    const body = problem.validation([{ field: 'body.url', message: 'Required' }]).toBody('abc');
    expect(problemSchema.parse(body)).toEqual(body);
    expect(body).toMatchObject({
      type: 'urn:shortforge:problem:validation',
      status: 400,
      requestId: 'abc',
      errors: [{ field: 'body.url', message: 'Required' }],
    });
  });

  it('sets the headers of the helpers that need them', () => {
    expect(problem.unauthenticated().headers).toEqual({ 'WWW-Authenticate': 'Bearer' });
    expect(problem.methodNotAllowed(['GET', 'POST']).headers).toEqual({ Allow: 'GET, POST' });
    const limited = problem.rateLimited(7);
    expect(limited.headers).toEqual({ 'Retry-After': '7' });
    expect(limited.retryAfter).toBe(7);
  });

  it.each([
    ['validation', 400, problem.validation([{ field: 'body', message: 'm' }])],
    ['unauthenticated', 401, problem.unauthenticated()],
    ['forbidden', 403, problem.forbidden('no')],
    ['not-found', 404, problem.notFound()],
    ['method-not-allowed', 405, problem.methodNotAllowed(['GET'])],
    ['conflict', 409, problem.conflict('keyword', 'taken')],
    ['payload-too-large', 413, problem.payloadTooLarge()],
    ['unsupported-media-type', 415, problem.unsupportedMediaType()],
    ['rate-limited', 429, problem.rateLimited(3)],
    ['unavailable', 503, problem.unavailable()],
  ] as const)('the %s helper gives status %i, its slug and its URN type', (slug, status, error) => {
    expect(error.slug).toBe(slug);
    expect(error.status).toBe(status);
    const body = error.toBody('id-1');
    expect(problemSchema.parse(body)).toEqual(body);
    expect(body.type).toBe(`urn:shortforge:problem:${slug}`);
    expect(body.requestId).toBe('id-1');
    expect(body.title).not.toBe('');
    expect(body.detail).not.toBe('');
  });

  it('takes an optional title for forbidden and an optional detail for conflict', () => {
    const forbidden = problem.forbidden('Not from here', 'Origin not allowed');
    expect(forbidden.title).toBe('Origin not allowed');
    expect(forbidden.detail).toBe('Not from here');
    expect(problem.forbidden('Only this').title).toBe('Forbidden');
    const conflict = problem.conflict('username', 'taken', 'Cannot do that');
    expect(conflict.detail).toBe('Cannot do that');
    expect(conflict.errors).toEqual([{ field: 'username', message: 'taken' }]);
    expect(problem.conflict().detail).toBe('The request conflicts with the current state.');
  });

  it('titles a missing credential "Authentication required"', () => {
    expect(problem.unauthenticated().title).toBe('Authentication required');
  });

  it('prefixes each field error and returns the same error', () => {
    const error = problem.conflict('username', 'taken');
    const result = prefixFields(error, 'body');
    expect(result).toBe(error);
    expect(result.errors).toEqual([{ field: 'body.username', message: 'taken' }]);
    expect(prefixFields(result, 'body').errors).toEqual([
      { field: 'body.username', message: 'taken' },
    ]);
    expect(prefixFields(problem.notFound(), 'params').errors).toBeUndefined();
  });
});
