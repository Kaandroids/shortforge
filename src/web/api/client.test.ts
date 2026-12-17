import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError, api, setOnUnauthenticated } from './client.js';
import { json, mockApi, noContent, problem } from '../test/render.js';

const thing = z.object({ id: z.number() });

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('the call did not fail');
}

afterEach(() => {
  setOnUnauthenticated(undefined);
});

describe('api', () => {
  it('calls /api/v1 with the cookie, JSON and the body', async () => {
    mockApi({ 'POST /things': json(201, { id: 7 }) });
    const result = await api('POST', '/things', { body: { name: 'x' }, schema: thing });
    expect(result).toEqual({ id: 7 });
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/things');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      body: '{"name":"x"}',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    });
  });

  it('sends no content type without a body', async () => {
    mockApi({ 'GET /things': json(200, { id: 1 }) });
    await api('GET', '/things', { schema: thing });
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ Accept: 'application/json' });
  });

  it('calls onStatus with the status of a success, and not for an error', async () => {
    mockApi({
      'POST /things': json(200, { id: 1 }),
      'PUT /things': json(201, { id: 2 }),
      'GET /gone': problem(404, 'not-found', 'Not found'),
    });
    const seen: number[] = [];
    const onStatus = (status: number) => seen.push(status);
    await api('POST', '/things', { schema: thing, onStatus });
    await api('PUT', '/things', { schema: thing, onStatus });
    await failure(api('GET', '/gone', { schema: thing, onStatus }));
    expect(seen).toEqual([200, 201]);
  });

  it('answers undefined for 204', async () => {
    mockApi({ 'DELETE /things/1': noContent() });
    expect(await api('DELETE', '/things/1')).toBeUndefined();
  });

  it('turns a Problem Details answer into an error with its field list', async () => {
    mockApi({
      'POST /things': problem(400, 'validation', 'Validation failed', {
        errors: [
          { field: 'body.username', message: 'Too short' },
          { field: 'body.username', message: 'Second message' },
          { field: 'body.password', message: 'Too weak' },
          { field: 'query.page', message: 'Not a number' },
        ],
      }),
    });
    const error = await failure(api('POST', '/things', { body: {} }));
    expect(error).toMatchObject({
      status: 400,
      slug: 'validation',
      title: 'Validation failed',
      detail: 'Validation failed.',
      requestId: 'req-1',
    });
    expect(error.errors).toHaveLength(4);
    expect(error.fieldErrors()).toEqual({
      username: 'Too short',
      password: 'Too weak',
      page: 'Not a number',
    });
  });

  it('keeps the retry time of a 429, from the body or else from the header', async () => {
    mockApi({
      'GET /a': problem(429, 'rate-limited', 'Too many requests', { retryAfter: 840 }),
      'GET /b': new Response(
        JSON.stringify({
          type: 'urn:shortforge:problem:rate-limited',
          title: 'Too many requests',
          status: 429,
          detail: 'Slow down.',
          requestId: 'r',
        }),
        { status: 429, headers: { 'Retry-After': '30' } },
      ),
    });
    expect((await failure(api('GET', '/a'))).retryAfter).toBe(840);
    expect((await failure(api('GET', '/b'))).retryAfter).toBe(30);
  });

  it('falls back to the slug of the status for a problem type it does not know', async () => {
    const body = (type: string) => ({
      type,
      title: 'Odd',
      status: 409,
      detail: 'Odd.',
      requestId: 'r',
    });
    mockApi({
      'GET /a': json(409, body('urn:shortforge:problem:no-such-slug')),
      'GET /b': json(409, body('https://example.com/problem')),
      'GET /c': json(409, body('urn:shortforge:problem:toString')),
    });
    for (const path of ['/a', '/b', '/c']) {
      expect((await failure(api('GET', path))).slug).toBe('conflict');
    }
  });

  it('turns an answer that is not Problem Details into a generic server error', async () => {
    mockApi({
      'GET /html': new Response('<html>Bad gateway</html>', {
        status: 502,
        headers: { 'X-Request-Id': 'abc' },
      }),
      'GET /odd': json(500, { message: 'boom' }),
    });
    const html = await failure(api('GET', '/html'));
    expect(html).toMatchObject({ status: 502, slug: 'server-error', requestId: 'abc' });
    expect(html.title).toBe('Something went wrong');
    expect(html.errors).toEqual([]);
    expect(await failure(api('GET', '/odd'))).toMatchObject({ status: 500, slug: 'server-error' });
  });

  it('treats a success body that does not fit its schema as a server error', async () => {
    mockApi({ 'GET /things': json(200, { id: 'seven' }) });
    expect(await failure(api('GET', '/things', { schema: thing }))).toMatchObject({
      status: 200,
      slug: 'server-error',
    });
  });

  it('maps a network failure to status 0 and the slug "network"', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    const error = await failure(api('GET', '/things'));
    expect(error).toMatchObject({ status: 0, slug: 'network' });
    expect(error.title).toBe('The server cannot be reached');
  });

  it('calls the handler on a 401 and still throws', async () => {
    const handler = vi.fn();
    setOnUnauthenticated(handler);
    mockApi({ 'GET /me': problem(401, 'unauthenticated', 'Authentication required') });
    expect(await failure(api('GET', '/me'))).toMatchObject({
      status: 401,
      slug: 'unauthenticated',
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not call the handler for a 401 when the caller asks to throw, or for other errors', async () => {
    const handler = vi.fn();
    setOnUnauthenticated(handler);
    mockApi({
      'POST /session': problem(401, 'unauthenticated', 'Invalid username or password'),
      'GET /x': problem(403, 'forbidden', 'Forbidden'),
    });
    const error = await failure(api('POST', '/session', { body: {}, on401: 'throw' }));
    expect(error.title).toBe('Invalid username or password');
    await failure(api('GET', '/x'));
    expect(handler).not.toHaveBeenCalled();
  });
});
