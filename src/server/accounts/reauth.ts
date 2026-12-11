import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import type { AttemptLimit } from '../api/index.js';
import type { Db } from '../operations/index.js';
import type { Passwords } from './passwords.js';
import { users } from './schema.js';

export interface ReauthDeps {
  db: Db;
  passwords: Passwords;
  /** The attempt store that sign-in shares, keyed by the canonical username. */
  usernameLimit: AttemptLimit;
}

/**
 * Checks the caller's current password for a sensitive action. The attempt is counted first, so
 * parallel guesses meet the limit before any is verified; a correct password gives it back.
 * A wrong one is a 400 on `body.currentPassword` and stays counted.
 */
export async function reauthenticate(
  { db, passwords, usernameLimit }: ReauthDeps,
  request: FastifyRequest,
  currentPassword: string,
): Promise<void> {
  const caller = request.auth?.user;
  if (caller === undefined) throw problem.unauthenticated();
  usernameLimit.count(caller.username);
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, caller.id));
  if (row === undefined) throw problem.unauthenticated();
  if (!(await passwords.verify(row.passwordHash, currentPassword))) {
    throw problem.validation([
      { field: 'body.currentPassword', message: t('accounts.currentPasswordWrong') },
    ]);
  }
  usernameLimit.refund(caller.username);
}
