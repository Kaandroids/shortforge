import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { problem } from '../../shared/problem.js';
import type { Db } from '../operations/index.js';
import { testConfig } from '../test/config.js';
import { createAuthenticate } from './authenticate.js';
import {
  cookieName,
  isExpired,
  slideDue,
  slidExpiry,
  SESSION_MAX_AGE_MS,
  SESSION_TTL_MS,
} from './sessions.js';
import { isTokenShaped, randomToken, sha256Hex } from './tokens.js';

const DAY = 86_400_000;
const http = testConfig({ PUBLIC_URL: 'http://localhost:3000' });
const https = testConfig({ PUBLIC_URL: 'https://short.example' });

describe('the cookie name', () => {
  it('is sf_session for an http PUBLIC_URL and __Host-sf_session for https', () => {
    expect(cookieName(http)).toBe('sf_session');
    expect(cookieName(https)).toBe('__Host-sf_session');
  });
});

describe('tokens', () => {
  it('are 43 base64url characters of 32 random bytes, and never repeat', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(randomToken()).not.toBe(a);
  });

  it('are stored as the lower-case hex SHA-256', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('are recognised by shape', () => {
    expect(isTokenShaped(randomToken())).toBe(true);
    expect(isTokenShaped('short')).toBe(false);
    expect(isTokenShaped(`${randomToken()}=`)).toBe(false);
    expect(isTokenShaped('+'.repeat(43))).toBe(false);
  });
});

describe('the sliding rule', () => {
  const now = Date.parse('2026-03-01T12:00:00Z');

  it('slides only when last_seen_at is older than 5 minutes', () => {
    expect(slideDue(new Date(now - (5 * 60_000 - 1000)), now)).toBe(false);
    expect(slideDue(new Date(now - (5 * 60_000 + 1000)), now)).toBe(true);
  });

  it('extends the expiry to 30 days from now', () => {
    const created = new Date(now - 10 * DAY);
    expect(slidExpiry(created, now).getTime()).toBe(now + SESSION_TTL_MS);
  });

  it('never goes beyond 90 days after creation', () => {
    const created = new Date(now - 80 * DAY);
    expect(slidExpiry(created, now).getTime()).toBe(created.getTime() + SESSION_MAX_AGE_MS);
  });

  it('treats expires_at <= now and created_at <= now - 90 days as expired', () => {
    const fresh = new Date(now - DAY);
    expect(isExpired({ createdAt: fresh, expiresAt: new Date(now + 1000) }, now)).toBe(false);
    expect(isExpired({ createdAt: fresh, expiresAt: new Date(now) }, now)).toBe(true);
    expect(
      isExpired(
        { createdAt: new Date(now - SESSION_MAX_AGE_MS), expiresAt: new Date(now + DAY) },
        now,
      ),
    ).toBe(true);
  });
});

describe('authenticate without a database', () => {
  // Any use of the database fails the test: these requests must not reach it.
  const db = new Proxy(
    {},
    {
      get() {
        throw new Error('the database was used');
      },
    },
  ) as Db;
  const authenticate = createAuthenticate({ db, config: http });
  const reply = {} as FastifyReply;
  const request = (headers: Record<string, string>, cookies: Record<string, string>) =>
    ({ headers, cookies }) as unknown as FastifyRequest;

  it('gives null for no cookie', async () => {
    expect(await authenticate(request({}, {}), reply)).toBeNull();
  });

  it.each(['', 'short', 'x'.repeat(44), `${'a'.repeat(42)}!`])(
    'gives null for the malformed cookie %j without a query',
    async (value) => {
      expect(await authenticate(request({}, { sf_session: value }), reply)).toBeNull();
    },
  );

  it('ignores the cookie of the other name', async () => {
    const other = { '__Host-sf_session': randomToken() };
    expect(await authenticate(request({}, other), reply)).toBeNull();
  });

  it('ignores an Authorization header with another scheme', async () => {
    const headers = { authorization: 'Basic dXNlcjpwdw==' };
    expect(await authenticate(request(headers, {}), reply)).toBeNull();
  });

  it.each(['Bearer', 'Bearer abc', 'bearer abc', 'BEARER  abc'])(
    'refuses the Bearer header %j with 401 and never tries the cookie',
    async (authorization) => {
      const cookies = { sf_session: randomToken() };
      const failure = await authenticate(request({ authorization }, cookies), reply).catch(
        (e: unknown) => e,
      );
      expect(failure).toEqual(problem.unauthenticated());
    },
  );
});
