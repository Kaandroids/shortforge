import { createAttemptLimit, type ApiFeature, type Authenticate } from '../api/index.js';
import type { Config, Db } from '../operations/index.js';
import { createAuthenticate } from './authenticate.js';
import { LOGIN_USERNAME_LIMIT } from './limits.js';
import { argon2Passwords, prepareDummyHash, type Passwords } from './passwords.js';
import { meRoutes } from './routes/me.js';
import { sessionRoutes } from './routes/session.js';

export interface AccountsDeps {
  db: Db;
  config: Config;
  /** Test seam: the hashing functions; default the Argon2id implementation of passwords.ts. */
  passwords?: Passwords;
  /** Test seam: the clock of the username limit; default `Date.now`. */
  now?: () => number;
}

export interface Accounts {
  /** Settles once the dummy hash is ready; startup awaits it before listening. */
  ready: Promise<void>;
  authenticate: Authenticate;
  feature: ApiFeature;
}

/** Builds the accounts part of the API: the authenticator and the feature with its routes. */
export function createAccounts({ db, config, passwords, now }: AccountsDeps): Accounts {
  // Starts the dummy hash at once, so the first unknown-user sign-in costs the same as any other.
  const ready =
    passwords === undefined ? prepareDummyHash().then(() => undefined) : Promise.resolve();
  // A failure is reported to whoever awaits `ready`; it must not be unhandled before that.
  ready.catch(() => undefined);
  const shared = { db, config, passwords: passwords ?? argon2Passwords };
  return {
    ready,
    authenticate: createAuthenticate({ db, config }),
    feature: {
      name: 'accounts',
      routes: async (scope) => {
        // One store per app instance, shared by sign-in and the password checks of later routes.
        const usernameLimit = createAttemptLimit({ ...LOGIN_USERNAME_LIMIT, now });
        const deps = { ...shared, usernameLimit };
        await scope.register(sessionRoutes(deps));
        await scope.register(meRoutes(deps));
      },
    },
  };
}
