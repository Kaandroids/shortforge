import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkKeyword,
  createLinkBodySchema,
  expandQuerySchema,
  linkParamsSchema,
  linkSchema,
  updateLinkBodySchema,
  type LinkBody,
} from '../../../shared/links.js';
import { prefixFields, problem, ProblemError } from '../../../shared/problem.js';
import { t } from '../../../shared/strings.js';
import { usernamesById } from '../../accounts/index.js';
import type { Config, Db } from '../../operations/index.js';
import { toLinkBody } from '../body.js';
import type { CreateLinkContext, CreateLinkInput, CreateLinkResult } from '../create.js';
import type { EditContext, LinkPatch } from '../edit.js';
import { LINK_CREATE_LIMIT } from '../limits.js';
import { findByKeyword, getLinkById } from '../lookups.js';
import type { LinkRecord } from '../record.js';

export interface LinkRouteDeps {
  db: Db;
  config: Config;
  createLink(input: CreateLinkInput, context: CreateLinkContext): Promise<CreateLinkResult>;
  updateLink(id: number, patch: LinkPatch, context: EditContext): Promise<LinkRecord>;
  deleteLink(id: number, context: EditContext): Promise<void>;
}

/** The keyword of a short URL of this site, or undefined when the text is anything else. */
export function keywordOfShortUrl(text: string, publicUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (parsed.origin !== new URL(publicUrl).origin) return undefined;
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  const match = /^\/([^/]+)\/?$/.exec(parsed.pathname);
  const keyword = match?.[1];
  if (keyword === undefined || !checkKeyword(keyword).ok) return undefined;
  return keyword;
}

const withField = (error: unknown, part: 'body' | 'query' | 'params'): unknown =>
  error instanceof ProblemError ? prefixFields(error, part) : error;

export const linkRoutes =
  (deps: LinkRouteDeps): FastifyPluginAsyncZod =>
  (scope) => {
    const { db, config } = deps;

    const bodyOf = async (record: LinkRecord): Promise<LinkBody> => {
      const names =
        record.createdBy === null
          ? new Map<string, string>()
          : await usernamesById(db, [record.createdBy]);
      return toLinkBody(record, config.publicUrl, names);
    };
    const notFound = (): ProblemError => problem.notFound(t('links.notFound'));

    scope.post(
      '/links',
      {
        config: { limit: LINK_CREATE_LIMIT },
        schema: {
          summary: 'Create a link',
          description:
            'Answers 201 with the new link. When duplicate long URLs are not allowed and the URL already has a link, answers 200 with that link and creates nothing. At most 60 creations a minute per user, sessions and API keys together.',
          body: createLinkBodySchema,
          response: { 200: linkSchema, 201: linkSchema },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        let result: CreateLinkResult;
        try {
          result = await deps.createLink(request.body, {
            actor: caller.user,
            requestId: request.id,
          });
        } catch (error) {
          throw withField(error, 'body');
        }
        reply.code(result.outcome === 'created' ? 201 : 200);
        return bodyOf(result.link);
      },
    );

    // A static route: it wins over `/links/:id`.
    scope.get(
      '/links/expand',
      {
        schema: {
          summary: 'Expand a short URL',
          description:
            'Gives the link of a short URL of this site or of a keyword. Give exactly one of `shortUrl` and `keyword`.',
          querystring: expandQuerySchema,
          response: { 200: linkSchema },
        },
      },
      async (request) => {
        const { shortUrl, keyword: given } = request.query;
        if ((shortUrl === undefined) === (given === undefined)) {
          throw problem.validation([{ field: 'query', message: t('links.expandOne') }]);
        }
        let keyword: string;
        if (shortUrl !== undefined) {
          const parsed = keywordOfShortUrl(shortUrl, config.publicUrl);
          if (parsed === undefined) {
            throw problem.validation([
              { field: 'query.shortUrl', message: t('links.expandShortUrl') },
            ]);
          }
          keyword = parsed;
        } else {
          keyword = given ?? '';
          const checked = checkKeyword(keyword);
          if (!checked.ok) {
            throw problem.validation([{ field: 'query.keyword', message: t(checked.message) }]);
          }
        }
        const found = await findByKeyword(db, keyword);
        const record = found === undefined ? undefined : await getLinkById(db, found.id);
        if (record === undefined) throw notFound();
        return bodyOf(record);
      },
    );

    scope.get(
      '/links/:id',
      {
        schema: {
          summary: 'Read a link',
          params: linkParamsSchema,
          response: { 200: linkSchema },
        },
      },
      async (request) => {
        const record = await getLinkById(db, request.params.id);
        if (record === undefined) throw notFound();
        return bodyOf(record);
      },
    );

    scope.patch(
      '/links/:id',
      {
        schema: {
          summary: 'Edit a link',
          description:
            'Changes any of `url`, `keyword` and `title`; a field left out stays as it is, and saving what is stored succeeds. An empty or null `title` clears it. The id, the click count, the creation date and the creator never change. Any signed-in user may edit any link.',
          params: linkParamsSchema,
          body: updateLinkBodySchema,
          response: { 200: linkSchema },
        },
      },
      async (request) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        let record: LinkRecord;
        try {
          record = await deps.updateLink(request.params.id, request.body, {
            actor: caller.user,
            requestId: request.id,
          });
        } catch (error) {
          throw withField(error, 'body');
        }
        return bodyOf(record);
      },
    );

    scope.delete(
      '/links/:id',
      {
        schema: {
          summary: 'Delete a link',
          description:
            "Deletes the link and, with it, its click history. Any signed-in user may delete any link. The link's short URL then answers 404.",
          params: linkParamsSchema,
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const caller = request.auth;
        if (caller === null) throw problem.unauthenticated();
        await deps.deleteLink(request.params.id, {
          actor: caller.user,
          requestId: request.id,
        });
        return reply.code(204).send(null);
      },
    );
    return Promise.resolve();
  };
