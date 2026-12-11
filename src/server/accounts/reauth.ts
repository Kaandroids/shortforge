import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { problem, ProblemError } from '../../shared/problem.js';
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
  let correct: boolean;
  try {
    correct = await passwords.verify(row.passwordHash, currentPassword);
  } catch (err) {
    // A full hashing queue refuses the load, not the password: it must not use up the budget.
    if (err instanceof ProblemError && err.slug === 'unavailable') {
      usernameLimit.refund(caller.username);
    }
    throw err;
  }
  if (!correct) {
    throw problem.validation([
      { field: 'body.currentPassword', message: t('accounts.currentPasswordWrong') },
    ]);
  }
  usernameLimit.refund(caller.username);
}
