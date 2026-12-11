import { canonicalUsernameOrUndefined } from '../../shared/accounts.js';

const WINDOW_MS = 15 * 60_000;

/** Per IPv6 /48 (an IPv4 address by itself), before validation. */
export const LOGIN_NETWORK_LIMIT = { max: 100, timeWindowMs: WINDOW_MS, key: 'network' } as const;
/** Per client address (IPv6 by its /64), before validation. */
export const LOGIN_ADDRESS_LIMIT = { max: 10, timeWindowMs: WINDOW_MS, key: 'address' } as const;
/** Per canonical username, counted in the handler: sign-in and the password checks share it. */
export const LOGIN_USERNAME_LIMIT = { max: 10, timeWindowMs: WINDOW_MS, size: 50_000 } as const;

/** The canonical form of a username that can exist, else undefined (no counter is made for it). */
export function loginUsernameKey(input: string): string | undefined {
  return canonicalUsernameOrUndefined(input);
}
