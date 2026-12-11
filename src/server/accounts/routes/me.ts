import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  apiKeyBodySchema,
  apiKeySchema,
  createdApiKeySchema,
  meSchema,
} from '../../../shared/accounts.js';
import { problem } from '../../../shared/problem.js';
import type { Db } from '../../operations/index.js';
import { createApiKey, listApiKeys, revokeApiKey } from '../api-keys.js';
import { holdCaller, reauthenticate, type ReauthDeps } from '../reauth.js';
import { users } from '../schema.js';

export type MeRouteDeps = ReauthDeps & { db: Db };

export const meRoutes =
  (deps: MeRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    const { db } = deps;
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
