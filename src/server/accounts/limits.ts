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
 * Per canonical username: the attempts verified while `LOGIN_USERNAME_LIMIT` is full. Only an
 * attempt from a network without wrong passwords counts here; a correct one gives it back. With
 * both counters, at most 20 wrong passwords per username are verified in a window, however many
 * addresses the guesses come from.
 */
export const LOGIN_OVERFLOW_PER_USERNAME = {
  max: 10,
  timeWindowMs: WINDOW_MS,
  size: 50_000,
} as const;
/**
 * Per network (an IPv4 address, an IPv6 /48): the wrong passwords it sent in the window. A network
 * with none may still try a username whose counter is full; it is a mark, never a limit by itself.
 */
export const LOGIN_FAILED_NETWORKS = {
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
  /**
   * The password was right: gives back everything that `begin` counted, in the windows it was
   * counted in (nothing once such a window has passed).
   */
  correct(): void;
  /**
   * The password was wrong: everything stays counted. Throws the 429 of the username counter, with
   * the seconds left at this moment, when the attempt was let through over a full counter, so the
   * answer equals a refused attempt's.
   */
  wrong(): void;
  /** The password could not be checked (a full hashing queue): gives everything back. */
  abandoned(): void;
}

export interface PasswordAttempts {
  /**
   * Counts an attempt for `username` (undefined: a name that cannot exist, which has no counter)
   * from `network` (`networkKey` of the client), before any lookup or hash. When the username's
   * counter is full, it throws its 429 unless the network has no wrong password in the window and
   * the username's overflow counter has room; then the attempt goes on.
   */
  begin(username: string | undefined, network: string): PasswordAttempt;
}

/**
 * The attempt counters that sign-in and the password checks share: the per-username budget, used
 * up only by wrong passwords, the per-username overflow past it, and the mark of the networks that
 * sent wrong passwords. All are counted before verifying, so parallel guesses meet them before any
 * is checked.
 */
export function createPasswordAttempts(
  stores: { usernames?: AttemptLimit; overflow?: AttemptLimit; failedNetworks?: AttemptLimit } = {},
): PasswordAttempts {
  const usernames = stores.usernames ?? createAttemptLimit(LOGIN_USERNAME_LIMIT);
  const overflow = stores.overflow ?? createAttemptLimit(LOGIN_OVERFLOW_PER_USERNAME);
  const failedNetworks = stores.failedNetworks ?? createAttemptLimit(LOGIN_FAILED_NETWORKS);
  const isLimited = (err: unknown): err is ProblemError =>
    err instanceof ProblemError && err.slug === 'rate-limited';
  return {
    begin(username, network) {
      let usernameWindow: number | undefined;
      let overflowWindow: number | undefined;
      let overFull = false;
      if (username !== undefined) {
        try {
          usernameWindow = usernames.count(username);
        } catch (err) {
          if (!isLimited(err)) throw err;
          if (failedNetworks.holds(network)) throw err;
          usernameWindow = usernames.window(username);
          try {
            overflowWindow = overflow.count(username);
          } catch (overflowErr) {
            if (!isLimited(overflowErr)) throw overflowErr;
            // Both budgets are used up: refused before verifying, like any refused attempt.
            throw err;
          }
          overFull = true;
        }
      }
      // Marked before verifying, so parallel attempts from this network already see a failure.
      const networkWindow = failedNetworks.count(network);
      const giveBack = (): void => {
        if (username !== undefined) {
          usernames.refund(username, usernameWindow);
          if (overflowWindow !== undefined) overflow.refund(username, overflowWindow);
        }
        failedNetworks.refund(network, networkWindow);
      };
      return {
        correct: giveBack,
        abandoned: giveBack,
        wrong() {
          if (!overFull || username === undefined) return;
          // Built now, so its Retry-After equals that of an attempt refused at this moment.
          const refusal = usernames.refusal(username);
          if (refusal !== undefined) throw refusal;
        },
      };
    },
  };
}
