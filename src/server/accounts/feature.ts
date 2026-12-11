import type { Config, Db } from '../operations/index.js';
import { argon2Passwords, prepareDummyHash, type Passwords } from './passwords.js';

export interface AccountsDeps {
  db: Db;
  config: Config;
  /** Test seam: the hashing functions; default the Argon2id implementation of passwords.ts. */
  passwords?: Passwords;
}

/** The parts of the module that the composition root hands on. */
export interface Accounts {
  passwords: Passwords;
}

export function createAccounts(deps: AccountsDeps): Accounts {
  const passwords = deps.passwords ?? argon2Passwords;
  // The first unknown-user sign-in must cost the same as any other: compute the dummy hash now.
  if (passwords === argon2Passwords) void prepareDummyHash().catch(() => undefined);
  return { passwords };
}
