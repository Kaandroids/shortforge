import { isIP } from 'node:net';
import { resolveHost, type ResolveHost } from './fetch-title/resolve.js';

/** How long an answer is kept. */
export const OWN_ADDRESSES_TTL_MS = 5 * 60 * 1000;

export interface OwnAddressesOptions {
  /** Test seam: default `resolveHost`. */
  resolve?: ResolveHost;
  /** Test seam: the clock, in milliseconds. */
  now?: () => number;
  ttlMs?: number;
}

/**
 * The addresses of the host of `publicUrl`, for refusing a long URL that is one of them. An IP
 * literal host is its own address and is not resolved. A name is resolved and the answer kept
 * for five minutes; a failed or empty resolution gives `[]`, is not kept, and is tried again at
 * the next call.
 */
export function createOwnAddresses(
  publicUrl: string,
  options: OwnAddressesOptions = {},
): () => Promise<readonly string[]> {
  const resolve = options.resolve ?? resolveHost;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? OWN_ADDRESSES_TTL_MS;
  const hostname = new URL(publicUrl).hostname;
  const literal = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  if (isIP(literal) !== 0) return () => Promise.resolve([literal]);

  let kept: { addresses: readonly string[]; until: number } | undefined;
  let pending: Promise<readonly string[]> | undefined;
  return () => {
    if (kept !== undefined && now() < kept.until) return Promise.resolve(kept.addresses);
    pending ??= resolve(hostname.replace(/\.+$/, ''))
      .then((addresses) => {
        if (addresses.length > 0) kept = { addresses, until: now() + ttlMs };
        return addresses;
      })
      .catch((): readonly string[] => [])
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
