import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import {
  canonicalUsername,
  canonicalUsernameOrUndefined,
  passwordSchema,
  usernameSchema,
} from '../../shared/accounts.js';
import { problem, type FieldError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import {
  audit,
  type AuditActor,
  type AuditContext,
  type Db,
  type DbTransaction,
} from '../operations/index.js';
import { isUniqueViolation } from './db-errors.js';
import { argon2Passwords, type Passwords } from './passwords.js';
import { holdCaller, type VerifiedCaller } from './reauth.js';
import { revokeAllApiKeys, type Guard } from './api-keys.js';
import { sessions, users } from './schema.js';
import { deleteOtherSessions, rotateSession } from './sessions.js';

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
 * Creates a user and returns the stored row as the list shows it. The username is stored in
 * lower case, the password as an Argon2id hash. Field errors name `username` or `password`; a
 * taken name (in any case) is a conflict on `username`. A guard runs first in the insert's
 * transaction and can refuse it.
 */
export async function addUser(
  db: Db,
  input: { username: string; password: string },
  ctx: AuditContext,
  passwords: Passwords = argon2Passwords,
  guard?: Guard,
): Promise<UserInfo> {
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
  const values = { username: canonicalUsername(name.data), passwordHash, createdAt: new Date() };
  let row: typeof users.$inferSelect | undefined;
  try {
    [row] =
      guard === undefined
        ? await db.insert(users).values(values).returning()
        : await db.transaction(async (tx) => {
            await guard(tx);
            return tx.insert(users).values(values).returning();
          });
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
  return toInfo(row);
}

/** Creates a user; see `addUser`. Returns only the id and the stored username. */
export async function createUser(
  db: Db,
  input: { username: string; password: string },
  ctx: AuditContext,
  passwords: Passwords = argon2Passwords,
): Promise<UserRef> {
  const { id, username } = await addUser(db, input, ctx, passwords);
  return { id, username };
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
    apiKeysRevoked: 0,
  });
}

/** A user as the user list shows it. Dates are ISO 8601 UTC strings; a missing time is null. */
export interface UserInfo {
  id: string;
  username: string;
  createdAt: string;
  lastLoginAt: string | null;
}

const infoColumns = {
  id: users.id,
  username: users.username,
  createdAt: users.createdAt,
  lastLoginAt: users.lastLoginAt,
};

function toInfo(row: {
  id: string;
  username: string;
  createdAt: Date;
  lastLoginAt: Date | null;
}): UserInfo {
  return {
    id: row.id,
    username: row.username,
    createdAt: row.createdAt.toISOString(),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
  };
}

/**
 * One page of users ordered by username, and the number of all users, read in one transaction so
 * that the two agree. Never selects the hash.
 */
export async function listUsers(
  db: Db,
  { page, pageSize }: { page: number; pageSize: number },
): Promise<{ items: UserInfo[]; totalItems: number }> {
  return db.transaction(
    async (tx) => {
      const rows = await tx
        .select(infoColumns)
        .from(users)
        .orderBy(asc(users.username))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const [total] = await tx.select({ value: count() }).from(users);
      return { items: rows.map(toInfo), totalItems: total?.value ?? 0 };
    },
    { accessMode: 'read only', isolationLevel: 'repeatable read' },
  );
}

/** The user with this id as the list shows it, or undefined. */
export async function getUserInfo(db: Db, id: string): Promise<UserInfo | undefined> {
  const [row] = await db.select(infoColumns).from(users).where(eq(users.id, id));
  return row === undefined ? undefined : toInfo(row);
}

/**
 * The user names of the given ids, as a map from id to username. An id with no user is left out.
 * Read-only; for the modules that store a user id and show the name.
 */
export async function usernamesById(
  db: Db | DbTransaction,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((row) => [row.id, row.username]));
}

/** Namespace 2 is accounts; object 1 is the deletion of users. */
const USER_DELETION_LOCK = [2, 1] as const;

/**
 * Deletes a user for another user. Deletions are serialised by an advisory lock, and the caller
 * must still hold, so two users deleting each other cannot leave none. The sessions and keys go
 * by cascade. Deleting oneself is a conflict; an unknown id is a not-found error.
 */
export async function deleteUser(
  db: Db,
  input: { caller: VerifiedCaller; targetId: string },
  ctx: AuditContext,
): Promise<void> {
  const target = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${USER_DELETION_LOCK[0]}, ${USER_DELETION_LOCK[1]})`,
    );
    // The caller must still exist, with the password that was checked and the session used.
    await holdCaller(tx, input.caller);
    if (input.targetId === input.caller.userId) {
      throw problem.conflict(undefined, undefined, t('accounts.cannotDeleteSelf'));
    }
    const [deleted] = await tx
      .delete(users)
      .where(eq(users.id, input.targetId))
      .returning({ id: users.id, username: users.username });
    return deleted;
  });
  if (target === undefined) throw problem.notFound(t('accounts.userNotFound'));
  audit('user.deleted', ctx.actor, {
    requestId: ctx.requestId,
    targetUserId: target.id,
    targetUsername: target.username,
  });
}

/**
 * A reset by another user: replaces the hash, deletes every session of the target and, unless
 * told not to, revokes all the target's API keys, in one transaction. The caller has checked that
 * the target is not the caller.
 */
export async function setPasswordById(
  db: Db,
  input: { userId: string; newPassword: string; revokeApiKeys: boolean },
  ctx: AuditContext,
  passwords: Passwords = argon2Passwords,
  guard?: Guard,
): Promise<void> {
  const checked = checkPassword(input.newPassword);
  if ('error' in checked) throw problem.validation([checked.error]);
  const passwordHash = await passwords.hash(checked.password);
  const result = await db.transaction(async (tx) => {
    await guard?.(tx);
    const [updated] = await tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, input.userId))
      .returning({ id: users.id, username: users.username });
    if (updated === undefined) return undefined;
    await tx.delete(sessions).where(eq(sessions.userId, updated.id));
    const revoked = input.revokeApiKeys ? await revokeAllApiKeys(tx, updated.id) : 0;
    return { user: updated, revoked };
  });
  if (result === undefined) throw problem.notFound(t('accounts.userNotFound'));
  audit('user.password_reset', ctx.actor, {
    requestId: ctx.requestId,
    targetUserId: result.user.id,
    targetUsername: result.user.username,
    apiKeysRevoked: result.revoked,
  });
}

/**
 * The own password change, after the caller's current password was verified. The new hash is
 * computed before the transaction. In one transaction it replaces the hash, gives the current
 * session a new token, deletes the user's other sessions and, when asked, revokes all keys. A
 * session that no longer holds the presented token ends the change with a 401 and nothing is kept.
 */
export async function changeOwnPassword(
  db: Db,
  input: {
    /** What the re-authentication verified. */
    caller: VerifiedCaller;
    /** SHA-256 of the token the request presented. */
    tokenHash: string;
    newPassword: string;
    revokeApiKeys: boolean;
  },
  ctx: AuditContext,
  passwords: Passwords = argon2Passwords,
): Promise<{ token: string; expiresAt: Date; now: number }> {
  const checked = checkPassword(input.newPassword);
  if ('error' in checked) throw problem.validation([{ ...checked.error, field: 'newPassword' }]);
  const passwordHash = await passwords.hash(checked.password);
  const now = Date.now();
  const { caller } = input;
  const changed = await db.transaction(async (tx) => {
    // The user row is locked for writing while it still holds the verified hash: a reset or
    // another change since the check makes this a 401. The session is locked next, as the same
    // token that was presented.
    const [locked] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, caller.userId), eq(users.passwordHash, caller.passwordHash)))
      .for('update');
    if (locked === undefined) throw problem.unauthenticated();
    const rotated = await rotateSession(tx, caller.sessionId, input.tokenHash, now);
    if (rotated === undefined) throw problem.unauthenticated();
    await tx.update(users).set({ passwordHash }).where(eq(users.id, caller.userId));
    await deleteOtherSessions(tx, caller.userId, caller.sessionId);
    const revoked = input.revokeApiKeys ? await revokeAllApiKeys(tx, caller.userId) : 0;
    return { rotated, revoked };
  });
  audit('user.password_changed', ctx.actor, { requestId: ctx.requestId, count: changed.revoked });
  return { ...changed.rotated, now };
}
