import { canonicalUsernameOrUndefined } from '../../shared/accounts.js';
import { ProblemError } from '../../shared/problem.js';
import { createAttemptLimit, type AttemptLimit } from '../api/index.js';

const WINDOW_MS = 15 * 60_000;

/** Per IPv6 /48 (an IPv4 address by itself), before validation. */
export const LOGIN_NETWORK_LIMIT = { max: 100, timeWindowMs: WINDOW_MS, key: 'network' } as const;
/** Per client address (IPv6 by its /64), before validation. */
export const LOGIN_ADDRESS_LIMIT = { max: 10, timeWindowMs: WINDOW_MS, key: 'address' } as const;
/**
 * Per canonical username, counted in the handler: sign-in and the password checks share it. Only
 * wrong passwords keep their attempt; a correct one gives it back.
 */
export const LOGIN_USERNAME_LIMIT = { max: 10, timeWindowMs: WINDOW_MS, size: 50_000 } as const;
/**
 * Per client address: the wrong passwords it sent in the window. An address with none may still
 * try a username whose counter is full; it is a mark, never a limit by itself.
 */
export const LOGIN_FAILED_ADDRESSES = {
  max: Number.MAX_SAFE_INTEGER,
  timeWindowMs: WINDOW_MS,
  size: 50_000,
} as const;

/** The canonical form of a username that can exist, else undefined (no counter is made for it). */
export function loginUsernameKey(input: string): string | undefined {
  return canonicalUsernameOrUndefined(input);
}

/** One password check, begun before the password is verified. */
export interface PasswordAttempt {
  /** The password was right: gives back everything that `begin` counted. */
  correct(): void;
  /**
   * The password was wrong: everything stays counted. Throws the 429 of the username counter when
   * the attempt was let through over a full counter, so the answer equals a refused attempt's.
   */
  wrong(): void;
  /** The password could not be checked (a full hashing queue): gives everything back. */
  abandoned(): void;
}

export interface PasswordAttempts {
  /**
   * Counts an attempt for `username` (undefined: a name that cannot exist, which has no counter)
   * from `address`, before any lookup or hash. When the username's counter is full, it throws its
   * 429 unless the address has no wrong password in the window; then the attempt goes on.
   */
  begin(username: string | undefined, address: string): PasswordAttempt;
}

/**
 * The attempt counters that sign-in and the password checks share: the per-username budget, used
 * up only by wrong passwords, and the mark of the addresses that sent wrong passwords. Both are
 * counted before verifying, so parallel guesses meet them before any is checked.
 */
export function createPasswordAttempts(
  stores: { usernames?: AttemptLimit; failedAddresses?: AttemptLimit } = {},
): PasswordAttempts {
  const usernames = stores.usernames ?? createAttemptLimit(LOGIN_USERNAME_LIMIT);
  const failedAddresses = stores.failedAddresses ?? createAttemptLimit(LOGIN_FAILED_ADDRESSES);
  return {
    begin(username, address) {
      let refused: ProblemError | undefined;
      if (username !== undefined) {
        try {
          usernames.count(username);
        } catch (err) {
          if (!(err instanceof ProblemError && err.slug === 'rate-limited')) throw err;
          if (failedAddresses.holds(address)) throw err;
          refused = err;
        }
      }
      // Marked before verifying, so parallel attempts from this address already see a failure.
      failedAddresses.count(address);
      const giveBack = (): void => {
        if (username !== undefined) usernames.refund(username);
        failedAddresses.refund(address);
      };
      return {
        correct: giveBack,
        abandoned: giveBack,
        wrong() {
          if (refused !== undefined) throw refused;
        },
      };
    },
  };
}
