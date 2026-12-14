import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  apiKeyBodySchema,
  apiKeySchema,
  createdApiKeySchema,
  meSchema,
  passwordChangeBodySchema,
} from '../../../shared/accounts.js';
import { problem, ProblemError } from '../../../shared/problem.js';
import { type Config, type Db } from '../../operations/index.js';
import { createApiKey, listApiKeys, revokeApiKey } from '../api-keys.js';
import { holdCaller, reauthenticate, type ReauthDeps } from '../reauth.js';
import { sessions, users } from '../schema.js';
import { isExpired, presentedToken, setSessionCookie } from '../sessions.js';
import { sha256Hex } from '../tokens.js';
import { changeOwnPassword } from '../users.js';

export type MeRouteDeps = ReauthDeps & { db: Db; config: Config };

export const meRoutes =
  (deps: MeRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    const { db, config, passwords } = deps;
    scope.get(
      '/me',
      {
        schema: {
          summary: 'The signed-in user',
          response: { 200: meSchema },
        },
      },
      async (request) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        const [row] = await db
          .select({
            id: users.id,
            username: users.username,
            createdAt: users.createdAt,
            lastLoginAt: users.lastLoginAt,
          })
          .from(users)
          .where(eq(users.id, caller.user.id));
        if (row === undefined) throw problem.unauthenticated();
        return {
          id: row.id,
          username: row.username,
          createdAt: row.createdAt.toISOString(),
          lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
        };
      },
    );

    scope.patch(
      '/me/password',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Change your own password',
          description:
            'Needs the current password; a wrong one counts toward the sign-in limit of the username. Your other sessions are signed out and this one gets a new cookie. Your API keys are revoked only when `revokeApiKeys` is true.',
          body: passwordChangeBodySchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller?.sessionId === undefined) throw problem.unauthenticated();
        const { currentPassword, newPassword, revokeApiKeys } = request.body;
        const sessionId = caller.sessionId;
        const presented = presentedToken(request, config);
        if (presented === undefined) throw problem.unauthenticated();
        // A parallel change of this session may have committed since it was authenticated; the
        // password check would then fail as a wrong password instead of a stale session.
        const sessionIsLive = async (): Promise<boolean> => {
          const [live] = await db
            .select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
            .from(sessions)
            .where(and(eq(sessions.id, sessionId), eq(sessions.tokenHash, sha256Hex(presented))));
          return live !== undefined && !isExpired(live, Date.now());
        };
        if (!(await sessionIsLive())) throw problem.unauthenticated();
        let held;
        try {
          held = await reauthenticate(deps, request, currentPassword);
        } catch (err) {
          // Only a wrong password can be a lost race. The attempt is not refunded here: a wrong
          // guess must stay counted even when the session turns out to be stale as well.
          if (
            err instanceof ProblemError &&
            err.slug === 'validation' &&
            !(await sessionIsLive())
          ) {
            throw problem.unauthenticated();
          }
          throw err;
        }
        const changed = await changeOwnPassword(
          db,
          {
            caller: held,
            tokenHash: sha256Hex(presented),
            newPassword,
            revokeApiKeys,
          },
          { actor: caller.user, requestId: request.id },
          passwords,
        );
        setSessionCookie(reply, config, changed.token, changed.expiresAt, changed.now);
        return reply.code(204).send(null);
      },
    );

    scope.get(
      '/me/api-keys',
      {
        schema: {
          summary: 'The API keys of the signed-in user',
          description: 'Newest first, revoked keys included. The key itself is never shown again.',
          response: { 200: z.object({ items: z.array(apiKeySchema) }) },
        },
      },
      async (request) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        return { items: await listApiKeys(db, caller.user.id) };
      },
    );

    scope.post(
      '/me/api-keys',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Create an API key',
          description:
            'Needs the current password. The full key is in this answer only; keep it, it cannot be shown again.',
          body: apiKeyBodySchema,
          response: { 201: createdApiKeySchema },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        const held = await reauthenticate(deps, request, request.body.currentPassword);
        const created = await createApiKey(
          db,
          { userId: caller.user.id, name: request.body.name },
          { actor: caller.user, requestId: request.id },
          (tx) => holdCaller(tx, held),
        );
        reply.code(201);
        return created;
      },
    );

    scope.delete(
      '/me/api-keys/:id',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Revoke an API key',
          description:
            'The key stops working at once and stays in the list with its revocation time.',
          params: z.object({ id: z.uuid() }),
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        await revokeApiKey(db, caller.user.id, request.params.id, {
          actor: caller.user,
          requestId: request.id,
        });
        return reply.code(204).send(null);
      },
    );
    return Promise.resolve();
  };
