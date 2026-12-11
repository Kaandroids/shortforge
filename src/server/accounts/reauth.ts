import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { problem, ProblemError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import type { AttemptLimit } from '../api/index.js';
import type { Db } from '../operations/index.js';
import type { Passwords } from './passwords.js';
import { sessions, users } from './schema.js';

export interface ReauthDeps {
  db: Db;
  passwords: Passwords;
  /** The attempt store that sign-in shares, keyed by the canonical username. */
  usernameLimit: AttemptLimit;
}

/** What a re-authentication verified: the caller's session and the password hash it checked. */
export interface VerifiedCaller {
  userId: string;
  sessionId: string;
  passwordHash: string;
}

/**
 * Inside the transaction of the action that the password check allows: takes a shared lock on the
 * caller's user row and session row, and refuses with 401 when the password was changed or the
 * session deleted since the check (a reset by another user does both). A reset that is still
 * running makes this wait for its commit, then fail. The user row is locked first, as a reset
 * locks it, so the two never wait for each other.
 */
export async function holdCaller(tx: Pick<Db, 'select'>, caller: VerifiedCaller): Promise<void> {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, caller.userId), eq(users.passwordHash, caller.passwordHash)))
    .for('share');
  if (user === undefined) throw problem.unauthenticated();
  const [session] = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, caller.sessionId), eq(sessions.userId, caller.userId)))
    .for('share');
  if (session === undefined) throw problem.unauthenticated();
}

/**
 * Checks the caller's current password for a sensitive action. The attempt is counted first, so
 * parallel guesses meet the limit before any is verified; a correct password gives it back.
 * A wrong one is a 400 on `body.currentPassword` and stays counted. The action then runs in a
 * transaction that starts with `holdCaller` on the returned value.
 */
export async function reauthenticate(
  { db, passwords, usernameLimit }: ReauthDeps,
  request: FastifyRequest,
  currentPassword: string,
): Promise<VerifiedCaller> {
  const caller = request.auth?.user;
  const sessionId = request.auth?.sessionId;
  if (caller === undefined || sessionId === undefined) throw problem.unauthenticated();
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
  return { userId: caller.id, sessionId, passwordHash: row.passwordHash };
}
