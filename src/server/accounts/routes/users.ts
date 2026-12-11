import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  deleteUserBodySchema,
  newUserBodySchema,
  passwordResetBodySchema,
  userSchema,
} from '../../../shared/accounts.js';
import { pageInfo, pagedQuerySchema, pagedResponseSchema } from '../../../shared/pagination.js';
import { prefixFields, problem, ProblemError } from '../../../shared/problem.js';
import { t } from '../../../shared/strings.js';
import type { Db } from '../../operations/index.js';
import { reauthenticate, type ReauthDeps } from '../reauth.js';
import { createUser, deleteUser, getUserInfo, listUsers, setPasswordById } from '../users.js';

export type UserRouteDeps = ReauthDeps & { db: Db };

const idParams = z.object({ id: z.uuid() });

export const userRoutes =
  (deps: UserRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    const { db, passwords } = deps;

    scope.get(
      '/users',
      {
        schema: {
          summary: 'List users',
          description: 'Ordered by username. Every user has the same rights.',
          querystring: pagedQuerySchema,
          response: { 200: pagedResponseSchema(userSchema) },
        },
      },
      async (request) => {
        const { page, pageSize } = request.query;
        const { items, totalItems } = await listUsers(db, { page, pageSize });
        return { items, ...pageInfo(page, pageSize, totalItems) };
      },
    );

    scope.post(
      '/users',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Add a user',
          description: "Needs the caller's current password.",
          body: newUserBodySchema,
          response: { 201: userSchema },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        const { username, password, currentPassword } = request.body;
        await reauthenticate(deps, request, currentPassword);
        let created;
        try {
          created = await createUser(
            db,
            { username, password },
            { actor: caller.user, requestId: request.id },
            passwords,
          );
        } catch (error) {
          throw error instanceof ProblemError ? prefixFields(error, 'body') : error;
        }
        const info = await getUserInfo(db, created.id);
        if (info === undefined) throw new Error('the new user cannot be read');
        reply.code(201);
        return info;
      },
    );

    scope.delete(
      '/users/:id',
      {
        config: { auth: 'session' },
        schema: {
          summary: 'Delete a user',
          description:
            "Needs the caller's current password. The user's sessions and API keys are deleted; you cannot delete yourself.",
          params: idParams,
          body: deleteUserBodySchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        await reauthenticate(deps, request, request.body.currentPassword);
        await deleteUser(
          db,
          { callerId: caller.user.id, targetId: request.params.id },
          { actor: caller.user, requestId: request.id },
        );
        return reply.code(204).send(null);
      },
    );

    scope.post(
      '/users/:id/password',
      {
        config: { auth: 'session' },
        schema: {
          summary: "Reset another user's password",
          description:
            "Needs the caller's current password. All sessions of the user are deleted, and their API keys are revoked unless revokeApiKeys is false. Your own password is changed with PATCH /me/password.",
          params: idParams,
          body: passwordResetBodySchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        const { password, currentPassword, revokeApiKeys } = request.body;
        await reauthenticate(deps, request, currentPassword);
        if (request.params.id === caller.user.id) {
          throw problem.conflict(undefined, undefined, t('accounts.useAccountScreen'));
        }
        try {
          await setPasswordById(
            db,
            { userId: request.params.id, newPassword: password, revokeApiKeys },
            { actor: caller.user, requestId: request.id },
            passwords,
          );
        } catch (error) {
          throw error instanceof ProblemError ? prefixFields(error, 'body') : error;
        }
        return reply.code(204).send(null);
      },
    );
    return Promise.resolve();
  };
