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
