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

/** Control characters and the bidi overrides and isolates (U+202A-U+202E, U+2066-U+2069). */
const FORBIDDEN_NAME_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

/** The name of an API key: 1 to 64 characters, without control or bidi-control characters. */
export const KEY_NAME_MAX = 64;
export const keyNameSchema = z
  .string()
  .max(KEY_NAME_MAX * 4, t('accounts.keyNameInvalid'))
  .refine(
    (name) => {
      const length = [...name].length;
      return length >= 1 && length <= KEY_NAME_MAX;
    },
    { message: t('accounts.keyNameInvalid') },
  )
  .refine((name) => !FORBIDDEN_NAME_CHARACTERS.test(name), {
    message: t('accounts.keyNameCharacters'),
  });

/** The caller's own password, sent again by sensitive actions. It is only verified. */
export const currentPasswordSchema = z.string().min(1).max(PASSWORD_INPUT_LIMIT);

/** The body of `POST /me/api-keys`. */
export const apiKeyBodySchema = z.strictObject({
  name: keyNameSchema,
  currentPassword: currentPasswordSchema,
});

/** An API key as the list shows it: never the key itself. Dates are ISO 8601 UTC strings. */
export const apiKeySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
    revokedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'ApiKey' });

/** The answer that creates a key: the only place where the full key ever appears. */
export const createdApiKeySchema = apiKeySchema
  .extend({ key: z.string() })
  .meta({ id: 'CreatedApiKey' });

/** A user as the user list shows it. Dates are ISO 8601 UTC strings; a missing time is null. */
export const userSchema = z
  .object({
    id: z.uuid(),
    username: z.string(),
    createdAt: z.iso.datetime(),
    lastLoginAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'User' });

/** The body of `POST /users`: the new account and the caller's own password. */
export const newUserBodySchema = z.strictObject({
  username: usernameSchema,
  password: passwordSchema,
  currentPassword: currentPasswordSchema,
});

/** The body of `DELETE /users/:id`. */
export const deleteUserBodySchema = z.strictObject({ currentPassword: currentPasswordSchema });

/** The body of `POST /users/:id/password`. The target's API keys are revoked unless told not to. */
export const passwordResetBodySchema = z.strictObject({
  password: passwordSchema,
  currentPassword: currentPasswordSchema,
  revokeApiKeys: z.boolean().default(true),
});

/** The body of `PATCH /me/password`. The caller's keys are kept unless told to revoke them. */
export const passwordChangeBodySchema = z.strictObject({
  currentPassword: currentPasswordSchema,
  newPassword: passwordSchema,
  revokeApiKeys: z.boolean().default(false),
});
