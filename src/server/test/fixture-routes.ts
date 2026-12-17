import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApiFeature } from '../api/index.js';
import type { Db } from '../operations/index.js';
import { problem, problemSchema } from '../../shared/problem.js';
import { pageInfo, pagedQuerySchema, pagedResponseSchema } from '../../shared/pagination.js';

const thing = z.object({ id: z.string(), name: z.string() });

/** Routes that exercise every rule of the API framework; for tests only. */
export function fixtureFeature(db?: Db): ApiFeature {
  return {
    name: 'fixtures',
    routes: (scope) => {
      scope.get(
        '/things',
        {
          schema: {
            summary: 'List things',
            querystring: z.strictObject({ q: z.string().optional() }),
            response: { 200: z.object({ items: z.array(thing) }) },
          },
        },
        (request) => ({
          items: [{ id: '1', name: request.query.q ?? 'first', secret: 'not sent' }].slice(0, 1),
        }),
      );
      const all = Array.from({ length: 53 }, (_, i) => ({
        id: String(i + 1),
        name: `thing ${i + 1}`,
      }));
      scope.get(
        '/paged',
        {
          schema: {
            summary: 'List things by page',
            querystring: pagedQuerySchema.extend({ keyword: z.string().optional() }),
            response: { 200: pagedResponseSchema(thing) },
          },
        },
        (request) => {
          const { page, pageSize, keyword } = request.query;
          const found = all.filter((item) => keyword === undefined || item.name.includes(keyword));
          const offset = (page - 1) * pageSize;
          return {
            items: found.slice(offset, offset + pageSize),
            ...pageInfo(page, pageSize, found.length),
          };
        },
      );
      scope.post(
        '/things',
        {
          schema: {
            summary: 'Create a thing',
            body: z.strictObject({ name: z.string().min(1) }),
            response: { 201: thing },
          },
        },
        (request, reply) => {
          reply.code(201);
          return { id: '2', name: request.body.name };
        },
      );
      scope.get(
        '/things/:id',
        {
          schema: {
            summary: 'Read a thing',
            params: z.strictObject({ id: z.string() }),
            response: { 200: thing },
          },
        },
        () => {
          throw problem.notFound();
        },
      );
      scope.delete(
        '/things/:id',
        {
          schema: {
            summary: 'Delete a thing',
            params: z.strictObject({ id: z.string() }),
            response: { 200: z.object({ deleted: z.boolean() }) },
          },
        },
        () => ({ deleted: true }),
      );
      scope.get(
        '/numbered/:id',
        {
          schema: {
            summary: 'Read by a numeric id',
            params: z.strictObject({ id: z.string().regex(/^\d+$/) }),
            response: { 200: z.object({ id: z.string() }) },
          },
        },
        (request) => ({ id: request.params.id }),
      );
      scope.get(
        '/conflict',
        {
          schema: {
            summary: 'Always conflicts',
            response: { 200: z.object({}), 409: problemSchema },
          },
        },
        () => {
          throw problem.conflict();
        },
      );
      scope.get(
        '/whoami',
        {
          schema: {
            summary: 'The caller',
            response: { 200: z.object({ username: z.string(), via: z.string() }) },
          },
        },
        (request) => ({
          username: request.auth?.user.username ?? '',
          via: request.auth?.via ?? '',
        }),
      );
      scope.get(
        '/limited',
        {
          config: { limit: { max: 3, timeWindowMs: 60000 } },
          schema: { summary: 'A limited route', response: { 200: z.object({ ok: z.boolean() }) } },
        },
        () => ({ ok: true }),
      );
      const shared = { max: 2, timeWindowMs: 60000, bucket: 'fixture' } as const;
      for (const name of ['one', 'two']) {
        scope.get(
          `/shared-${name}`,
          {
            config: { limit: shared },
            schema: { summary: `Shares a counter (${name})`, response: { 200: z.object({}) } },
          },
          () => ({}),
        );
      }
      scope.get(
        '/boom',
        { schema: { summary: 'Always fails', response: { 200: z.object({}) } } },
        () => {
          throw new Error('boom-message-probe');
        },
      );
      scope.get(
        '/leak',
        {
          schema: {
            summary: 'Returns an unnamed field',
            response: { 200: z.object({ visible: z.string() }) },
          },
        },
        () => ({ visible: 'yes', hidden: 'no' }),
      );
      scope.get(
        '/bad-shape',
        {
          schema: {
            summary: 'Fails its response schema',
            response: { 200: z.object({ visible: z.string() }) },
          },
        },
        () => ({ visible: 42 }) as unknown as { visible: string },
      );
      scope.get(
        '/db',
        { schema: { summary: 'Queries the database', response: { 200: z.object({}) } } },
        async () => {
          if (db === undefined) throw new Error('the fixture has no database');
          await db.execute(sql`SELECT 1`);
          return {};
        },
      );
      scope.get(
        '/db-leak',
        { schema: { summary: 'Violates a constraint', response: { 200: z.object({}) } } },
        async () => {
          if (db === undefined) throw new Error('the fixture has no database');
          const probe = `leak-probe-${randomBytes(4).toString('hex')}`;
          const insert = () =>
            db.execute(sql`INSERT INTO settings (key, value) VALUES (${probe}, '"x"')`);
          await insert();
          await insert();
          return {};
        },
      );
      return Promise.resolve();
    },
  };
}

/** Two public routes, on paths from `PUBLIC_ROUTES`. */
export function fixturePublicFeature(): ApiFeature {
  return {
    name: 'public-fixtures',
    routes: (scope) => {
      scope.get(
        '/site',
        {
          config: { auth: 'none' },
          schema: { summary: 'A public route', response: { 200: z.object({ name: z.string() }) } },
        },
        () => ({ name: 'fixture' }),
      );
      scope.get(
        '/public/stats/:keyword',
        {
          config: { auth: 'none' },
          schema: {
            summary: 'A public route with a parameter',
            params: z.strictObject({ keyword: z.string() }),
            response: { 200: z.object({ keyword: z.string() }) },
          },
        },
        (request) => ({ keyword: request.params.keyword }),
      );
      return Promise.resolve();
    },
  };
}
