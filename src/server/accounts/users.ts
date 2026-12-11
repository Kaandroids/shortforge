import { eq, sql } from 'drizzle-orm';
import {
  canonicalUsername,
  canonicalUsernameOrUndefined,
  passwordSchema,
  usernameSchema,
} from '../../shared/accounts.js';
import { problem, type FieldError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import { audit, type AuditActor, type AuditContext, type Db } from '../operations/index.js';
import { isUniqueViolation } from './db-errors.js';
import { argon2Passwords, type Passwords } from './passwords.js';
import { sessions, users } from './schema.js';

export interface UserRef {
  id: string;
  username: string;
}

/** The actor of the operator's command line; a user id is a UUID, so the two never clash. */
export const OPERATOR: AuditActor = { id: 'operator', username: 'operator' };

/** Checks the password rule; returns the normalised password or the field error. */
function checkPassword(password: unknown): { password: string } | { error: FieldError } {
  const result = passwordSchema.safeParse(password);
  if (result.success) return { password: result.data };
  return { error: { field: 'password', message: t('accounts.passwordInvalid') } };
}

/**
 * Creates a user: the username is stored in lower case, the password as an Argon2id hash. Field
 * errors name `username` or `password`; a taken name (in any case) is a conflict on `username`.
 */
export async function createUser(
  db: Db,
  input: { username: string; password: string },
  ctx: AuditContext,
  passwords: Passwords = argon2Passwords,
): Promise<UserRef> {
  const errors: FieldError[] = [];
  const name = usernameSchema.safeParse(input.username);
  if (!name.success) {
    errors.push({ field: 'username', message: t('accounts.usernameInvalid') });
  }
  const checked = checkPassword(input.password);
  if ('error' in checked) errors.push(checked.error);
  if (!name.success || 'error' in checked) throw problem.validation(errors);

  // Hash before any transaction, so none waits on the hashing gate.
  const passwordHash = await passwords.hash(checked.password);
  const username = canonicalUsername(name.data);
  let row: UserRef | undefined;
  try {
    [row] = await db
      .insert(users)
      .values({ username, passwordHash, createdAt: new Date() })
      .returning({ id: users.id, username: users.username });
  } catch (err) {
    if (isUniqueViolation(err, 'users_username_unique')) {
      throw problem.conflict('username', t('accounts.usernameTaken'));
    }
    throw err;
  }
  if (row === undefined) throw new Error('user insert returned no row');
  audit('user.created', ctx.actor, {
    requestId: ctx.requestId,
    targetUserId: row.id,
    targetUsername: row.username,
  });
  return row;
}

/** True when at least one user exists. */
export async function hasUsers(db: Db): Promise<boolean> {
  const result = await db.execute<{ exists: boolean }>(
    sql`SELECT EXISTS (SELECT 1 FROM ${users}) AS "exists"`,
  );
  return result.rows[0]?.exists === true;
}

/** Finds a user by username in any case; never selects the hash. */
export async function findUserByUsername(db: Db, username: string): Promise<UserRef | undefined> {
  // Only a name that fits the username rule can exist: lower-casing alone would map U+212A to k.
  const canonical = canonicalUsernameOrUndefined(username);
  if (canonical === undefined) return undefined;
  const rows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(eq(users.username, canonical));
  return rows[0];
}

/**
 * The operator's reset: replaces the hash and deletes every session of the user, in one
 * transaction. API keys are kept. An unknown username is a not-found error.
 */
export async function resetPassword(
  db: Db,
  username: string,
  newPassword: string,
  passwords: Passwords = argon2Passwords,
): Promise<void> {
  const checked = checkPassword(newPassword);
  if ('error' in checked) throw problem.validation([checked.error]);
  const canonical = canonicalUsernameOrUndefined(username);
  const passwordHash = await passwords.hash(checked.password);
  if (canonical === undefined) throw problem.notFound(t('accounts.userNotFound'));
  const target = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.username, canonical))
      .returning({ id: users.id, username: users.username });
    if (updated === undefined) return undefined;
    await tx.delete(sessions).where(eq(sessions.userId, updated.id));
    return updated;
  });
  if (target === undefined) throw problem.notFound(t('accounts.userNotFound'));
  audit('user.password_reset', OPERATOR, {
    targetUserId: target.id,
    targetUsername: target.username,
    count: 0,
  });
}
