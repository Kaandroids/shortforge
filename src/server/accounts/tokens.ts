import { createHash, randomBytes } from 'node:crypto';

/** A random 256-bit token as 43 base64url characters, without padding. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The SHA-256 of a value in lower-case hex: the only form of a token the database holds. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** True for a string shaped like a session token: 43 base64url characters. */
export function isTokenShaped(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

const KEY_PREFIX = 'sf_';

/** A new API key: `sf_` plus 32 random bytes as 43 base64url characters (46 in all). */
export function randomApiKey(): string {
  return `${KEY_PREFIX}${randomToken()}`;
}

/** True for a string shaped like an API key. */
export function isApiKeyShaped(value: string): boolean {
  return /^sf_[A-Za-z0-9_-]{43}$/.test(value);
}

/** The first 8 characters of a key (`sf_` and 5 more), kept for display. */
export function apiKeyPrefix(key: string): string {
  return key.slice(0, 8);
}
