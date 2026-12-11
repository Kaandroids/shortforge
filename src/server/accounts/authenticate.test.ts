import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import type { Db } from '../operations/index.js';
import { testConfig } from '../test/config.js';
import { createAuthenticate } from './authenticate.js';
import { randomApiKey, randomToken } from './tokens.js';

const config = testConfig({ PUBLIC_URL: 'http://localhost:3000' });
const reply = { clearCookie: () => reply } as unknown as FastifyReply;
const cookies = { sf_session: randomToken() };

const request = (authorization: string) =>
  ({ headers: { authorization }, cookies }) as unknown as FastifyRequest;

/** A Db that records each `select()` and answers every query with no rows. */
function recordingDb(): { db: Db; selects: () => number } {
  let selects = 0;
  const chain: unknown = new Proxy(() => undefined, {
    get: (_target, prop) =>
      prop === 'then' ? (resolve: (rows: unknown[]) => void) => resolve([]) : chain,
    apply: () => chain,
  });
  const db = {
    select: () => {
      selects += 1;
      return chain;
    },
  } as unknown as Db;
  return { db, selects: () => selects };
}

describe('authenticate with a Bearer header and a valid-looking cookie', () => {
  it.each(['Bearer', 'Bearer ', 'Bearer nope', `Bearer  ${randomApiKey()}`, 'Bearer sf_short'])(
    'answers 401 for %j without any database query',
    async (header) => {
      const { db, selects } = recordingDb();
      const authenticate = createAuthenticate({ db, config });
      await expect(authenticate(request(header), reply)).rejects.toBeInstanceOf(ProblemError);
      await expect(authenticate(request(header), reply)).rejects.toMatchObject({ status: 401 });
      expect(selects()).toBe(0);
    },
  );

  it('answers 401 for an unknown well-formed key after one lookup, never trying the session', async () => {
    const { db, selects } = recordingDb();
    const authenticate = createAuthenticate({ db, config });
    await expect(authenticate(request(`Bearer ${randomApiKey()}`), reply)).rejects.toMatchObject({
      status: 401,
    });
    // Only the key lookup ran: a session lookup would be a second select.
    expect(selects()).toBe(1);
  });

  it('tries the cookie when the scheme is not Bearer', async () => {
    const { db, selects } = recordingDb();
    const authenticate = createAuthenticate({ db, config });
    await expect(authenticate(request('Basic dXNlcjpwdw=='), reply)).rejects.toMatchObject({
      status: 401,
    });
    expect(selects()).toBe(1);
  });
});
