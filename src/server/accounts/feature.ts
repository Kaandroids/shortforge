import type { ApiFeature, Authenticate } from '../api/index.js';
import type { Config, Db } from '../operations/index.js';
import { createAuthenticate } from './authenticate.js';
import { argon2Passwords, prepareDummyHash, type Passwords } from './passwords.js';
import { meRoutes } from './routes/me.js';
import { sessionRoutes } from './routes/session.js';

export interface AccountsDeps {
  db: Db;
  config: Config;
  /** Test seam: the hashing functions; default the Argon2id implementation of passwords.ts. */
  passwords?: Passwords;
}

export interface Accounts {
  authenticate: Authenticate;
  feature: ApiFeature;
}

/** Builds the accounts part of the API: the authenticator and the feature with its routes. */
export function createAccounts({ db, config, passwords }: AccountsDeps): Accounts {
  // Starts the dummy hash at once, so the first unknown-user sign-in costs the same as any other.
  if (passwords === undefined) void prepareDummyHash().catch(() => undefined);
  const deps = { db, config, passwords: passwords ?? argon2Passwords };
  return {
    authenticate: createAuthenticate({ db, config }),
    feature: {
      name: 'accounts',
      routes: async (scope) => {
        await scope.register(sessionRoutes(deps));
        await scope.register(meRoutes(deps));
      },
    },
  };
}
