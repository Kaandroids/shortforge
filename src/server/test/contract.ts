import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import type { z } from 'zod';
import { problemSchema } from '../../shared/problem.js';

/**
 * Checks an answer against its contract: the status, the content type (`application/json`, or
 * `application/problem+json` for an error) and the body against the schema, which is the Problem
 * schema for an error. A 204 has no body and no content type. Returns the parsed body.
 */
export function expectContract<T extends z.ZodType = typeof problemSchema>(
  response: LightMyRequestResponse,
  status: number,
  schema?: T,
): z.infer<T> {
  expect(response.statusCode, response.body).toBe(status);
  if (status === 204) {
    expect(response.body).toBe('');
    expect(response.headers['content-type']).toBeUndefined();
    return undefined as z.infer<T>;
  }
  const error = status >= 400;
  const contentType = String(response.headers['content-type']);
  expect(contentType).toMatch(error ? /^application\/problem\+json/ : /^application\/json/);
  const parsed = (error ? problemSchema : schema)?.safeParse(response.json());
  if (parsed === undefined) throw new Error('a success answer needs a schema');
  expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  if (error) expect((parsed.data as { status: number }).status).toBe(status);
  return parsed.data as z.infer<T>;
}
