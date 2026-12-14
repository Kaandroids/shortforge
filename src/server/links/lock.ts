import { createHash } from 'node:crypto';

/** Namespace 1 is operations, 2 accounts and 3 links, for two-key advisory locks. */
export const LINKS_LOCK_NAMESPACE = 3;

/**
 * The advisory-lock key of a normalised URL: the first four bytes of its SHA-256 as a signed
 * 32-bit integer. Two URLs may share a key; that only makes them wait for one another.
 */
export function urlLockKey(normalizedUrl: string): number {
  return createHash('sha256').update(normalizedUrl).digest().readInt32BE(0);
}
