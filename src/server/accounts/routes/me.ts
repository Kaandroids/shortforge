import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { meSchema } from '../../../shared/accounts.js';
import { problem } from '../../../shared/problem.js';
import type { Db } from '../../operations/index.js';
import { users } from '../schema.js';

export const meRoutes =
  ({ db }: { db: Db }): FastifyPluginAsyncZod =>
  (scope) => {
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
    return Promise.resolve();
  };
