import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createApiKey, createUser, type Passwords } from '../accounts/index.js';
import type { Db } from '../operations/index.js';
import { testConfig } from './config.js';

/** The origin that cookie-authenticated state changes must carry. */
export const ORIGIN = testConfig().publicUrl;

export interface FakePasswordsOptions {
  /** Awaited inside every hash and verification, to make them slow on demand. */
  delay?: () => Promise<void>;
}

/** Fast stand-in for the Argon2id functions. Its hashes pass the `$argon2id$` table check. */
export function fakePasswords(options: FakePasswordsOptions = {}): Passwords {
  const wait = async (): Promise<void> => {
    await options.delay?.();
  };
  return {
    hash: async (password) => {
      await wait();
      return `$argon2id$fake$${password}`;
    },
    verify: async (hash, password) => {
      await wait();
      return hash === `$argon2id$fake$${password}`;
    },
    verifyDummy: async () => {
      await wait();
      return false;
    },
    needsRehash: () => false,
  };
}

/** Creates a user through `createUser`; unset fields get random values. */
export async function createTestUser(
  db: Db,
  input: { username?: string; password?: string; passwords?: Passwords } = {},
): Promise<{ id: string; username: string; password: string }> {
  const username = input.username ?? `user-${randomBytes(4).toString('hex')}`;
  const password = input.password ?? randomBytes(12).toString('hex');
  const user = await createUser(db, { username, password }, { actor: null }, input.passwords);
  return { id: user.id, username: user.username, password };
}

/** Signs in through `POST /api/v1/session` and returns the `Cookie` header of the new session. */
export async function signIn(
  app: FastifyInstance,
  username: string,
  password: string,
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/session',
    payload: { username, password },
  });
  if (response.statusCode !== 201) throw new Error(`sign-in answered ${response.statusCode}`);
  const header = response.headers['set-cookie'];
  const match = typeof header === 'string' ? /^([^=]+=[^;]*)/.exec(header) : null;
  if (match?.[1] === undefined) throw new Error('sign-in set no cookie');
  return match[1];
}

/** Creates a key through `createApiKey` and returns the `Authorization` header that carries it. */
export async function bearerFor(
  db: Db,
  userId: string,
  name = 'test key',
): Promise<{ authorization: string }> {
  const created = await createApiKey(db, { userId, name }, { actor: null });
  return { authorization: `Bearer ${created.key}` };
}
