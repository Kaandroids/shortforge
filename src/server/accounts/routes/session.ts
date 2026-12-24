import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { loginBodySchema, userRefSchema } from '../../../shared/accounts.js';
import { problem, ProblemError } from '../../../shared/problem.js';
import { t } from '../../../shared/strings.js';
import { audit, networkKey, type Config, type Db } from '../../operations/index.js';
import {
  LOGIN_ADDRESS_LIMIT,
  LOGIN_NETWORK_LIMIT,
  loginUsernameKey,
  type PasswordAttempts,
} from '../limits.js';
import type { Passwords } from '../passwords.js';
import { sessions, users } from '../schema.js';
import {
  clearSessionCookie,
  deleteSessionById,
  expiredOf,
  insertSession,
  presentedToken,
  setSessionCookie,
} from '../sessions.js';
import { sha256Hex } from '../tokens.js';

export interface SessionRouteDeps {
  db: Db;
  config: Config;
  passwords: Passwords;
  /** Attempts per canonical username and network, shared with the password checks of other routes. */
  attempts: PasswordAttempts;
}

export const sessionRoutes =
  ({ db, config, passwords, attempts }: SessionRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    scope.post(
      '/session',
      {
        config: { auth: 'none', limit: [LOGIN_NETWORK_LIMIT, LOGIN_ADDRESS_LIMIT] },
        schema: {
          summary: 'Sign in',
          description:
            'Creates a session and sets the session cookie. A wrong password and an unknown username give the same answer.',
          body: loginBodySchema,
          response: { 201: userRefSchema },
        },
      },
      async (request, reply) => {
        const { username, password } = request.body;
        // A name that cannot exist is verified against the dummy hash, like an unknown one.
        const canonical = loginUsernameKey(username);
        // Before any lookup or hash, so a flood never reaches the hashing queue. A correct
        // password gives its attempt back; only wrong ones use up the username's budget.
        const attempt = attempts.begin(canonical, networkKey(request.ip));
        const [user] =
          canonical === undefined
            ? []
            : await db
                .select({
                  id: users.id,
                  username: users.username,
                  passwordHash: users.passwordHash,
                })
                .from(users)
                .where(eq(users.username, canonical));
        // Every hash and verification runs before BEGIN, so no transaction waits on the gate.
        let valid: boolean;
        try {
          valid =
            user === undefined
              ? await passwords.verifyDummy(password)
              : await passwords.verify(user.passwordHash, password);
        } catch (err) {
          // A full hashing queue refuses the load, not the password: it must not use up the budget.
          if (err instanceof ProblemError && err.slug === 'unavailable') attempt.abandoned();
          throw err;
        }
        if (user === undefined || !valid) {
          audit('auth.login_failed', null, { requestId: request.id });
          // Over a full username counter this is the same 429 as a refused attempt.
          attempt.wrong();
          throw problem.unauthenticated(t('accounts.invalidCredentials'));
        }
        attempt.correct();
        // The rehash is optional: a full hashing queue must not fail a correct sign-in.
        let rehash: string | undefined;
        if (passwords.needsRehash(user.passwordHash)) {
          try {
            rehash = await passwords.hash(password);
          } catch (err) {
            if (!(err instanceof ProblemError && err.slug === 'unavailable')) throw err;
          }
        }

        const presented = presentedToken(request, config);
        const now = Date.now();
        const created = await db.transaction(async (tx) => {
          // The password was checked before BEGIN: lock the row only while it still holds that
          // hash. A reset or a deletion in between ends the sign-in like a wrong password.
          const [locked] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)))
            .for('update');
          if (locked === undefined) {
            throw problem.unauthenticated(t('accounts.invalidCredentials'));
          }
          if (presented !== undefined) {
            await tx.delete(sessions).where(eq(sessions.tokenHash, sha256Hex(presented)));
          }
          await tx.delete(sessions).where(expiredOf(user.id, now));
          const made = await insertSession(tx, user.id, now);
          await tx
            .update(users)
            .set({
              lastLoginAt: new Date(now),
              ...(rehash === undefined ? {} : { passwordHash: rehash }),
            })
            .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)));
          return made;
        });
        setSessionCookie(reply, config, created.token, created.expiresAt, now);
        audit('auth.login', { id: user.id, username: user.username }, { requestId: request.id });
        reply.code(201);
        return { id: user.id, username: user.username };
      },
    );

    scope.delete(
      '/session',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Sign out',
          description: 'Deletes the session of the cookie and clears the cookie.',
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const auth = request.auth;
        if (auth?.sessionId === undefined) throw problem.unauthenticated();
        await deleteSessionById(db, auth.sessionId);
        clearSessionCookie(reply, config);
        audit('auth.logout', auth.user, { requestId: request.id });
        return reply.code(204).send(null);
      },
    );
    return Promise.resolve();
  };
