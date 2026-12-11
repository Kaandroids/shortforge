import { z } from 'zod';
import { t } from './strings.js';

/** The shapes the server accepts and the admin forms check; one rule for every entry point. */
const usernamePattern = /^[A-Za-z0-9._-]{3,64}$/;

/** At most this many UTF-16 units are looked at before counting, so a huge string fails fast. */
export const PASSWORD_INPUT_LIMIT = 512;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** ASCII letters, digits, dot, underscore and hyphen, 3 to 64 characters, in any case. */
export const usernameSchema = z.string().regex(usernamePattern, t('accounts.usernameInvalid'));

/** The stored form of a username: lower case, so that uniqueness ignores case. */
export function canonicalUsername(username: string): string {
  return username.toLowerCase();
}

/** The canonical form of a name that fits the username rule, else `undefined`. */
export function canonicalUsernameOrUndefined(username: string): string | undefined {
  return usernamePattern.test(username) ? canonicalUsername(username) : undefined;
}

/** NFC normalisation, applied before a password is hashed or verified. */
export function normalisePassword(password: string): string {
  return password.normalize('NFC');
}

/**
 * 12 to 128 Unicode code points after NFC normalisation, no composition rule. The output is the
 * normalised password.
 */
export const passwordSchema = z
  .string()
  .max(PASSWORD_INPUT_LIMIT, t('accounts.passwordInvalid'))
  .transform(normalisePassword)
  .refine(
    (password) => {
      const length = [...password].length;
      return length >= PASSWORD_MIN && length <= PASSWORD_MAX;
    },
    { message: t('accounts.passwordInvalid') },
  );

/** The sign-in body. The password is only verified, so it has no composition rule here. */
export const loginBodySchema = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(PASSWORD_INPUT_LIMIT),
});

/** A user as the session routes show it. */
export const userRefSchema = z
  .object({ id: z.uuid(), username: z.string() })
  .meta({ id: 'UserRef' });

/** The signed-in user, from `GET /me`. Dates are ISO 8601 UTC strings. */
export const meSchema = z
  .object({
    id: z.uuid(),
    username: z.string(),
    createdAt: z.iso.datetime(),
    lastLoginAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Me' });
