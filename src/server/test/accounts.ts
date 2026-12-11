import { randomBytes } from 'node:crypto';
import { createUser, type Passwords } from '../accounts/index.js';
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
