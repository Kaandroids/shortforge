import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { validate } from '@readme/openapi-parser';
import type { LightMyRequestResponse } from 'fastify';
import type { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkSchema, type LinkBody } from '../../shared/links.js';
import { problemSchema } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { bearerFor, createTestUser, fakePasswords, ORIGIN, signIn } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { expectContract as expectShape } from '../test/contract.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { linksApp, type LinksTestApp } from '../test/links.js';
import { incrementClickCount, LINK_CREATE_LIMIT } from './index.js';
import { links } from './schema.js';

/** `expectContract`, with the Problem schema when the answer is an error and no schema is given. */
function expectContract<T extends z.ZodType = typeof problemSchema>(
  response: LightMyRequestResponse,
  status: number,
  schema?: T,
): z.infer<T> {
  return expectShape(response, status, (schema ?? problemSchema) as T);
}

interface Person {
  id: string;
  username: string;
  cookie: string;
  key: { authorization: string };
}

describe.skipIf(skipWithoutDatabase)('the link endpoints against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let built: LinksTestApp;
  let app: FastifyInstance;
  let captured: ReturnType<typeof captureLogger>;
  const passwords = fakePasswords();
  const fetchTitle = vi.fn((url: string): Promise<string | null> => {
    void url;
    return Promise.resolve('Fetched title');
  });
  let ann: Person;
  let bob: Person;

  async function person(target: FastifyInstance): Promise<Person> {
    const created = await createTestUser(db, { passwords });
    return {
      id: created.id,
      username: created.username,
      cookie: await signIn(target, created.username, created.password),
      key: await bearerFor(db, created.id),
    };
  }

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    captured = captureLogger();
    setLogger(captured.logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    built = await linksApp(db, testConfig(), { fetchTitle });
    app = built.app;
    ann = await person(app);
    bob = await person(app);
  });
  afterAll(async () => {
    await app.close();
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    captured.lines.length = 0;
    fetchTitle.mockClear();
  });

  const session = (who: Person) => ({ cookie: who.cookie, origin: ORIGIN });
  const send = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    payload?: unknown,
    target: FastifyInstance = app,
  ) => target.inject({ method, url: `/api/v1${url}`, headers, payload: payload as never });
  const post = (payload: unknown, headers: Record<string, string> = session(ann)) =>
    send('POST', '/links', headers, payload);
  const count = async (): Promise<number> => (await db.select().from(links)).length;
  const auditEvents = () =>
    captured.lines.filter((line) => String(line['event']).startsWith('link.'));

  /** A link made through the creation function, so that it counts against no HTTP limit. */
  async function seed(who: Person, input: { url?: string; keyword?: string } = {}) {
    const token = randomBytes(5).toString('hex');
    const result = await built.links.createLink(
      { url: `https://example.test/${token}`, keyword: `k${token}`, ...input },
      { actor: { id: who.id, username: who.username }, skipTitleFetch: true },
    );
    return result.link;
  }

  describe('POST /links', () => {
    it('answers 201 with the full link for a session with the right Origin', async () => {
      const response = await post({
        url: 'https://example.test/a',
        keyword: 'abc',
        title: ' My <b>page</b> ',
      });
      const link = expectContract(response, 201, linkSchema);
      expect(link).toMatchObject({
        keyword: 'abc',
        url: 'https://example.test/a',
        title: 'My page',
        shortUrl: `${ORIGIN}/abc`,
        clickCount: 0,
        createdBy: { id: ann.id, username: ann.username },
      });
      expect(link.createdAt).toBe(link.updatedAt);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(Object.keys(link)).not.toContain('ip');
      expect(fetchTitle).not.toHaveBeenCalled();
    });

    it('generates a keyword and fetches the title when they are left out', async () => {
      const link = expectContract(await post({ url: 'https://example.test/b' }), 201, linkSchema);
      expect(link.keyword).toMatch(/^[A-Za-z0-9]{5,}$/);
      expect(link.title).toBe('Fetched title');
      expect(fetchTitle).toHaveBeenCalledWith('https://example.test/b');
      expect(
        expectContract(
          await post({ url: 'https://example.test/c', keyword: null, title: null }),
          201,
          linkSchema,
        ).keyword,
      ).toMatch(/^[A-Za-z0-9]+$/);
    });

    it('answers 200 with the existing link when duplicates are off, and stores nothing', async () => {
      const first = expectContract(
        await post({ url: 'https://example.test/d', keyword: 'one' }),
        201,
        linkSchema,
      );
      const again = await post(
        { url: 'https://EXAMPLE.test/d', keyword: 'two', title: 'Other' },
        session(bob),
      );
      expect(expectContract(again, 200, linkSchema)).toEqual(first);
      expect(await count()).toBe(1);
      expect(auditEvents()).toHaveLength(1);
    });

    it('answers 201 for a known URL when duplicates are allowed', async () => {
      const open = await linksApp(db, testConfig({ ALLOW_DUPLICATE_URLS: 'true' }), { fetchTitle });
      try {
        const headers = { ...ann.key };
        const a = expectContract(
          await send('POST', '/links', headers, { url: 'https://example.test/e' }, open.app),
          201,
          linkSchema,
        );
        const b = expectContract(
          await send('POST', '/links', headers, { url: 'https://example.test/e' }, open.app),
          201,
          linkSchema,
        );
        expect(a.id).not.toBe(b.id);
      } finally {
        await open.app.close();
      }
    });

    it('answers 403 for a session without the Origin or with a foreign one, and 401 without a credential', async () => {
      for (const headers of [
        { cookie: ann.cookie },
        { cookie: ann.cookie, origin: 'https://evil.example' },
      ] as Record<string, string>[]) {
        const refused = expectContract(await post({ url: 'https://example.test/f' }, headers), 403);
        expect(refused.title).toBe('Origin not allowed');
      }
      expectContract(await post({ url: 'https://example.test/f' }, {}), 401);
      expectContract(await post({ url: 'https://example.test/f' }, { origin: ORIGIN }), 401);
      expect(await count()).toBe(0);
    });

    it('accepts a bearer key without an Origin', async () => {
      const link = expectContract(
        await post({ url: 'https://example.test/g' }, ann.key),
        201,
        linkSchema,
      );
      expect(link.createdBy?.id).toBe(ann.id);
      expectContract(
        await post(
          { url: 'https://example.test/g2' },
          { ...bob.key, origin: 'https://evil.example' },
        ),
        201,
        linkSchema,
      );
    });

    it.each([
      ['url_scheme', { url: 'ftp://example.test/x' }, 'body.url'],
      ['url_invalid', { url: 'https://' }, 'body.url'],
      ['url_too_long', { url: `https://example.test/${'a'.repeat(2100)}` }, 'body.url'],
      ['short_url_loop', { url: `${ORIGIN}/abc` }, 'body.url'],
      ['keyword_invalid', { url: 'https://example.test/x', keyword: 'a b' }, 'body.keyword'],
      ['keyword_empty', { url: 'https://example.test/x', keyword: '' }, 'body.keyword'],
      ['keyword_reserved', { url: 'https://example.test/x', keyword: 'Admin' }, 'body.keyword'],
      ['title_too_long', { url: 'https://example.test/x', title: 'a'.repeat(1001) }, 'body.title'],
      ['url_missing', { keyword: 'abc' }, 'body.url'],
      ['url_not_text', { url: 5 }, 'body.url'],
    ])('answers 400 for %s with the field %s', async (_name, payload, field) => {
      const error = expectContract(await post(payload), 400);
      expect(error.errors?.map((e) => e.field)).toEqual([field]);
      expect(await count()).toBe(0);
    });

    it('refuses an unknown field and a body that is not JSON', async () => {
      expectContract(await post({ url: 'https://example.test/x', clickCount: 9 }), 400);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/links',
        headers: { ...session(ann), 'content-type': 'application/json' },
        payload: '{nope',
      });
      expectContract(response, 400);
    });

    it('answers 409 for a taken keyword, with the field body.keyword', async () => {
      await seed(bob, { keyword: 'taken' });
      const error = expectContract(
        await post({ url: 'https://example.test/h', keyword: 'taken' }),
        409,
      );
      expect(error.errors?.map((e) => e.field)).toEqual(['body.keyword']);
      expect(await count()).toBe(1);
    });

    it('answers 503 when no free keyword is found', async () => {
      await seed(bob, { keyword: 'same1' });
      const stuck = await linksApp(db, testConfig(), { randomKeyword: () => 'same1', fetchTitle });
      try {
        const error = expectContract(
          await send('POST', '/links', ann.key, { url: 'https://example.test/i' }, stuck.app),
          503,
        );
        expect(error.status).toBe(503);
        expect(await count()).toBe(1);
      } finally {
        await stuck.app.close();
      }
    });

    it('answers any other failure with 500, a request id and no internal text', async () => {
      const broken = await linksApp(db, testConfig(), {
        fetchTitle: () => Promise.reject(new Error('relation "links" secret-probe')),
      });
      try {
        const response = await send(
          'POST',
          '/links',
          ann.key,
          { url: 'https://example.test/j' },
          broken.app,
        );
        const error = expectContract(response, 500);
        expect(error.requestId).not.toBe('');
        expect(response.body).not.toContain('secret-probe');
        expect(response.body).not.toContain('relation');
      } finally {
        await broken.app.close();
      }
    });

    it('serialises two concurrent creations of one URL into one link', async () => {
      const results = await Promise.all([
        post({ url: 'https://example.test/race' }, session(ann)),
        post({ url: 'https://example.test/race' }, session(bob)),
      ]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
      expect(await count()).toBe(1);
    });

    it('writes one link.created event with the actor, link id and keyword and no URL', async () => {
      const link = expectContract(
        await post({
          url: 'https://example.test/secret-path',
          keyword: 'aud',
          title: 'Secret title',
        }),
        201,
        linkSchema,
      );
      const [event, ...rest] = auditEvents();
      expect(rest).toEqual([]);
      expect(event).toMatchObject({
        event: 'link.created',
        actorId: ann.id,
        actorUsername: ann.username,
        linkId: link.id,
        keyword: 'aud',
      });
      expect(JSON.stringify(event)).not.toContain('secret-path');
      expect(JSON.stringify(event)).not.toContain('Secret title');
    });
  });

  describe('the creation limit', () => {
    it('answers 429 from the 61st creation of a user, sessions and keys together, and stores nothing', async () => {
      const limited = await linksApp(db, testConfig(), { fetchTitle });
      try {
        const carol = await person(limited.app);
        const dave = await person(limited.app);
        expect(LINK_CREATE_LIMIT.max).toBe(60);
        for (let i = 0; i < 60; i++) {
          const headers = i % 2 === 0 ? session(carol) : carol.key;
          const made = await send(
            'POST',
            '/links',
            headers,
            { url: `https://example.test/l${i}` },
            limited.app,
          );
          expect(made.statusCode).toBe(201);
        }
        const stored = await count();
        const refused = await send(
          'POST',
          '/links',
          session(carol),
          { url: 'https://example.test/over' },
          limited.app,
        );
        const error = expectContract(refused, 429);
        expect(refused.headers['retry-after']).toMatch(/^\d+$/);
        expect(error.retryAfter).toBeGreaterThan(0);
        expect(await count()).toBe(stored);
        // The limit comes before the Origin check, the credential check and validation.
        expect(
          (await send('POST', '/links', { cookie: carol.cookie }, { url: 5 }, limited.app))
            .statusCode,
        ).toBe(429);
        expect(
          (
            await send(
              'POST',
              '/links',
              { ...carol.key, origin: 'https://evil.example' },
              { nope: 1 },
              limited.app,
            )
          ).statusCode,
        ).toBe(429);
        // Another user has a bucket of their own, and reading is not limited.
        expect(
          (
            await send(
              'POST',
              '/links',
              dave.key,
              { url: 'https://example.test/dave' },
              limited.app,
            )
          ).statusCode,
        ).toBe(201);
        expect(
          (await send('GET', '/links/expand?keyword=zzz', carol.key, undefined, limited.app))
            .statusCode,
        ).toBe(404);
      } finally {
        await limited.app.close();
      }
    });

    it('counts requests without a credential per address, before the 401', async () => {
      const limited = await linksApp(db, testConfig(), { fetchTitle });
      try {
        for (let i = 0; i < 60; i++) {
          expect(
            (await send('POST', '/links', {}, { url: 'https://example.test/x' }, limited.app))
              .statusCode,
          ).toBe(401);
        }
        expect(
          (await send('POST', '/links', {}, { url: 'https://example.test/x' }, limited.app))
            .statusCode,
        ).toBe(429);
      } finally {
        await limited.app.close();
      }
    });
  });

  describe('GET /links/:id', () => {
    it('answers the link for a session and a key, with the creator and no-store', async () => {
      const link = await seed(ann, { keyword: 'rd' });
      const response = await send('GET', `/links/${link.id}`, { cookie: bob.cookie });
      const body = expectContract(response, 200, linkSchema);
      expect(body).toMatchObject({
        id: link.id,
        keyword: 'rd',
        createdBy: { id: ann.id, username: ann.username },
        shortUrl: `${ORIGIN}/rd`,
      });
      expect(response.headers['cache-control']).toBe('no-store');
      expectContract(await send('GET', `/links/${link.id}`, bob.key), 200, linkSchema);
    });

    it('answers null for the creator of a link whose user is gone', async () => {
      const link = await seed(ann);
      await db.execute(sql`UPDATE links SET created_by = NULL WHERE id = ${link.id}`);
      expect(
        expectContract(await send('GET', `/links/${link.id}`, ann.key), 200, linkSchema).createdBy,
      ).toBeNull();
    });

    it('answers 404 for an unknown id and 400 for a malformed one', async () => {
      expectContract(await send('GET', '/links/999999', ann.key), 404);
      for (const id of ['abc', '0', '01', '-1', '1.5', '1234567890123456', '%20']) {
        const error = expectContract(await send('GET', `/links/${id}`, ann.key), 400);
        expect(error.errors?.map((e) => e.field)).toEqual(['params.id']);
      }
      expectContract(await send('GET', '/links/1', {}), 401);
    });

    it('changes nothing', async () => {
      const link = await seed(ann, { keyword: 'same' });
      const before = await db.select().from(links);
      for (const url of [`/links/${link.id}`, '/links/expand?keyword=same', '/links']) {
        await send('GET', url, ann.key);
      }
      for (const url of [`/links/${link.id}?action=delete`, `/links/${link.id}/delete`]) {
        await send('GET', url, ann.key);
      }
      expect(await db.select().from(links)).toEqual(before);
      expect(auditEvents()).toHaveLength(1);
    });
  });

  describe('PATCH /links/:id', () => {
    const patch = (id: number, payload: unknown, headers: Record<string, string> = session(ann)) =>
      send('PATCH', `/links/${id}`, headers, payload);

    it('changes only the title', async () => {
      const link = await seed(ann, { keyword: 'keep' });
      const body = expectContract(
        await patch(link.id, { title: ' New <i>title</i> ' }),
        200,
        linkSchema,
      );
      expect(body).toMatchObject({
        id: link.id,
        keyword: 'keep',
        url: link.url,
        title: 'New title',
        clickCount: 0,
      });
      expect(body.updatedAt >= body.createdAt).toBe(true);
    });

    it('renames, keeping the id, click count, creation date and creator', async () => {
      const link = await seed(ann, { keyword: 'old' });
      await db.transaction((tx) => incrementClickCount(tx, link.id, 7));
      const body = expectContract(
        await patch(link.id, { keyword: 'new' }, session(bob)),
        200,
        linkSchema,
      );
      expect(body).toMatchObject({
        id: link.id,
        keyword: 'new',
        clickCount: 7,
        createdBy: { id: ann.id },
      });
      expect(body.createdAt).toBe(link.createdAt.toISOString());
      expect(new Date(body.updatedAt).getTime()).toBeGreaterThan(link.createdAt.getTime());
      expect(body.shortUrl).toBe(`${ORIGIN}/new`);
      expectContract(await send('GET', '/links/expand?keyword=old', ann.key), 404);
    });

    it('changes the URL and its normalised form', async () => {
      const link = await seed(ann);
      const body = expectContract(
        await patch(link.id, { url: ' https://Example.test/moved ' }),
        200,
        linkSchema,
      );
      expect(body.url).toBe('https://Example.test/moved');
      // The new normalised form is the one that duplicates are checked against.
      const clash = await post({ url: 'https://example.test/moved' });
      expect(expectContract(clash, 200, linkSchema).id).toBe(link.id);
    });

    it('answers 200 for an unchanged save and writes nothing, no event either', async () => {
      const link = await seed(ann, { keyword: 'calm' });
      captured.lines.length = 0;
      const before = await db.select().from(links);
      for (const payload of [
        {},
        { keyword: 'calm' },
        { url: link.url, keyword: 'calm' },
        { title: null },
      ]) {
        expectContract(await patch(link.id, payload), 200, linkSchema);
      }
      expect(await db.select().from(links)).toEqual(before);
      expect(auditEvents()).toEqual([]);
    });

    it('clears the title with null and with an empty or blank text', async () => {
      const link = await seed(ann);
      for (const cleared of [null, '', '  <b></b> ']) {
        await patch(link.id, { title: 'Has one' });
        expect(
          expectContract(await patch(link.id, { title: cleared }), 200, linkSchema).title,
        ).toBeNull();
      }
    });

    it('answers 409 for a taken keyword, field body.keyword, and keeps the link', async () => {
      await seed(bob, { keyword: 'busy' });
      const link = await seed(ann, { keyword: 'mine' });
      const error = expectContract(
        await patch(link.id, { keyword: 'busy', title: 'Changed' }),
        409,
      );
      expect(error.errors?.map((e) => e.field)).toEqual(['body.keyword']);
      const [row] = await db
        .select()
        .from(links)
        .where(sql`id = ${link.id}`);
      expect(row?.keyword).toBe('mine');
      expect(row?.title).toBeNull();
    });

    it('answers 409 for a URL of another link when duplicates are off, and allows it when on', async () => {
      const other = await seed(bob, { url: 'https://example.test/taken' });
      const link = await seed(ann);
      const error = expectContract(
        await patch(link.id, { url: 'https://EXAMPLE.test/taken' }),
        409,
      );
      expect(error.errors?.map((e) => e.field)).toEqual(['body.url']);
      expect(other.id).not.toBe(link.id);
      const open = await linksApp(db, testConfig({ ALLOW_DUPLICATE_URLS: 'true' }), { fetchTitle });
      try {
        expectContract(
          await send(
            'PATCH',
            `/links/${link.id}`,
            ann.key,
            { url: 'https://example.test/taken' },
            open.app,
          ),
          200,
          linkSchema,
        );
      } finally {
        await open.app.close();
      }
    });

    it('answers 404 for an unknown id and 400 for invalid values', async () => {
      const link = await seed(ann);
      expectContract(await patch(999999, { title: 'x' }), 404);
      expectContract(await patch(0, { title: 'x' }), 400);
      for (const [payload, field] of [
        [{ url: 'ftp://x.test' }, 'body.url'],
        [{ url: `${ORIGIN}/abc` }, 'body.url'],
        [{ keyword: 'a b' }, 'body.keyword'],
        [{ keyword: '' }, 'body.keyword'],
        [{ keyword: 'api' }, 'body.keyword'],
        [{ keyword: null }, 'body.keyword'],
        [{ title: 'a'.repeat(1001) }, 'body.title'],
        [{ title: 5 }, 'body.title'],
      ] as const) {
        const error = expectContract(await patch(link.id, payload), 400);
        expect(error.errors?.map((e) => e.field)).toEqual([field]);
      }
      expectContract(await patch(link.id, { clickCount: 5 }), 400);
      expectContract(await patch(link.id, { createdBy: bob.id }), 400);
    });

    it('answers 403 for a session without the Origin and works with a key', async () => {
      const link = await seed(ann);
      expectContract(await patch(link.id, { title: 'x' }, { cookie: ann.cookie }), 403);
      expectContract(await patch(link.id, { title: 'x' }, {}), 401);
      expectContract(await patch(link.id, { title: 'x' }, bob.key), 200, linkSchema);
    });

    it('lets any user edit any link', async () => {
      const link = await seed(ann, { keyword: 'anns' });
      expect(
        expectContract(await patch(link.id, { keyword: 'bobs' }, session(bob)), 200, linkSchema)
          .createdBy?.id,
      ).toBe(ann.id);
      expect(
        expectContract(await patch(link.id, { title: 'by key' }, bob.key), 200, linkSchema).title,
      ).toBe('by key');
    });

    it('keeps updated_at at or after created_at for a link dated ahead', async () => {
      const link = await seed(ann);
      await db.execute(
        sql`UPDATE links SET created_at = now() + interval '1 day', updated_at = now() + interval '1 day' WHERE id = ${link.id}`,
      );
      const response = await patch(link.id, { title: 'Ahead' });
      const body = expectContract(response, 200, linkSchema);
      expect(body.updatedAt).toBe(body.createdAt);
    });

    it('writes link.updated with the flags and the old keyword, and never the URL or title', async () => {
      const link = await seed(ann, { keyword: 'before' });
      captured.lines.length = 0;
      await patch(
        link.id,
        { keyword: 'after', title: 'Secret title', url: 'https://example.test/secret-url' },
        session(bob),
      );
      await patch(link.id, { title: 'Another secret' }, session(bob));
      const [first, second, ...rest] = auditEvents();
      expect(rest).toEqual([]);
      expect(first).toMatchObject({
        event: 'link.updated',
        actorId: bob.id,
        actorUsername: bob.username,
        linkId: link.id,
        keyword: 'after',
        previousKeyword: 'before',
        urlChanged: true,
        titleChanged: true,
      });
      expect(second).toMatchObject({
        event: 'link.updated',
        keyword: 'after',
        urlChanged: false,
        titleChanged: true,
      });
      expect(second).not.toHaveProperty('previousKeyword');
      expect(JSON.stringify(captured.lines)).not.toContain('secret');
    });
  });

  describe('DELETE /links/:id', () => {
    const remove = (id: number | string, headers: Record<string, string> = session(ann)) =>
      send('DELETE', `/links/${id}`, headers);

    it('answers 204 and removes the link, whoever made it', async () => {
      const link = await seed(bob, { keyword: 'gone' });
      expectContract(await remove(link.id), 204);
      expect(await count()).toBe(0);
      expectContract(await send('GET', `/links/${link.id}`, ann.key), 404);
      expectContract(await send('GET', '/links/expand?keyword=gone', ann.key), 404);
    });

    it('works for a key without an Origin', async () => {
      const link = await seed(bob);
      expectContract(await remove(link.id, ann.key), 204);
    });

    it('answers 404 for an unknown or already deleted id, and 400 for a malformed one', async () => {
      const link = await seed(bob);
      expectContract(await remove(link.id), 204);
      expectContract(await remove(link.id), 404);
      expectContract(await remove(999999), 404);
      expectContract(await remove('abc'), 400);
    });

    it('is refused for a session without the Origin and without a credential, and a body is refused', async () => {
      const link = await seed(bob);
      expectContract(await remove(link.id, { cookie: ann.cookie }), 403);
      expectContract(await remove(link.id, {}), 401);
      expectContract(await send('DELETE', `/links/${link.id}`, session(ann), { force: true }), 400);
      expect(await count()).toBe(1);
    });

    it('is bound to its id: other links stay, and a GET never deletes', async () => {
      const keep = await seed(bob);
      const drop = await seed(bob);
      await send('GET', `/links/${drop.id}`, ann.key);
      expect(await count()).toBe(2);
      expectContract(await remove(drop.id), 204);
      expect((await db.select().from(links)).map((row) => row.id)).toEqual([keep.id]);
    });

    it('writes link.deleted with the actor, id and keyword and no URL', async () => {
      const link = await seed(bob, { keyword: 'bye', url: 'https://example.test/secret-path' });
      captured.lines.length = 0;
      expectContract(await remove(link.id), 204);
      const [event, ...rest] = auditEvents();
      expect(rest).toEqual([]);
      expect(event).toMatchObject({
        event: 'link.deleted',
        actorId: ann.id,
        linkId: link.id,
        keyword: 'bye',
      });
      expect(JSON.stringify(event)).not.toContain('secret-path');
      captured.lines.length = 0;
      await remove(link.id);
      expect(auditEvents()).toEqual([]);
    });
  });

  describe('click history', () => {
    /** Two events and two daily counts for the link, written straight into the tables. */
    async function seedClicks(linkId: number) {
      await db.execute(sql`
        INSERT INTO click_events (link_id, occurred_at, country, device)
        VALUES (${linkId}, '2026-03-10T10:00:00Z', 'GB', 'desktop'),
               (${linkId}, '2026-03-11T10:00:00Z', NULL, NULL)`);
      await db.execute(sql`
        INSERT INTO click_daily (link_id, day, count)
        VALUES (${linkId}, '2026-03-10', 1), (${linkId}, '2026-03-11', 1)`);
    }
    const clickRows = async (linkId: number) => ({
      events: (await db.execute(sql`SELECT 1 FROM click_events WHERE link_id = ${linkId}`)).rows
        .length,
      days: (await db.execute(sql`SELECT 1 FROM click_daily WHERE link_id = ${linkId}`)).rows
        .length,
    });

    it('follows a rename: the rows of click_events and click_daily keep the link id', async () => {
      const link = await seed(ann, { keyword: 'before' });
      await seedClicks(link.id);
      expectContract(
        await send('PATCH', `/links/${link.id}`, session(ann), { keyword: 'after' }),
        200,
        linkSchema,
      );
      expect(await clickRows(link.id)).toEqual({ events: 2, days: 2 });
    });

    it('DELETE removes the click events and the daily counts of the link by cascade', async () => {
      const link = await seed(ann);
      const other = await seed(bob);
      await seedClicks(link.id);
      await seedClicks(other.id);
      expectContract(await send('DELETE', `/links/${link.id}`, session(ann)), 204);
      expect(await clickRows(link.id)).toEqual({ events: 0, days: 0 });
      expect(await clickRows(other.id)).toEqual({ events: 2, days: 2 });
    });
  });

  describe('GET /links/expand', () => {
    const expand = (query: Record<string, string>, headers: Record<string, string> = ann.key) =>
      send('GET', `/links/expand?${new URLSearchParams(query).toString()}`, headers);

    it('answers the link for a keyword and for a short URL, with or without a slash and a query', async () => {
      const link = await seed(ann, { keyword: 'Hello_1' });
      expect(expectContract(await expand({ keyword: 'Hello_1' }), 200, linkSchema).id).toBe(
        link.id,
      );
      for (const shortUrl of [
        `${ORIGIN}/Hello_1`,
        `${ORIGIN}/Hello_1/`,
        `${ORIGIN}/Hello_1?utm_source=x#top`,
      ]) {
        expect(expectContract(await expand({ shortUrl }), 200, linkSchema).id).toBe(link.id);
      }
      expect(
        expectContract(await expand({ keyword: 'Hello_1' }, session(bob)), 200, linkSchema).id,
      ).toBe(link.id);
    });

    it('is exact about the case of the keyword', async () => {
      await seed(ann, { keyword: 'MixedCase' });
      expectContract(await expand({ keyword: 'mixedcase' }), 404);
    });

    it('answers 404 for an unknown keyword', async () => {
      const queries: Record<string, string>[] = [
        { keyword: 'nothing' },
        { shortUrl: `${ORIGIN}/nothing` },
      ];
      for (const query of queries) {
        const problem = expectContract(await expand(query), 404);
        expect(problem.detail).toBe(t('links.notFound'));
      }
    });

    it('answers 400 query.shortUrl for a foreign origin or another shape of URL', async () => {
      await seed(ann, { keyword: 'abc' });
      const refused = [
        'https://evil.example/abc',
        'http://localhost:3000.evil.example/abc',
        'https://localhost:3000/abc',
        'http://localhost:3001/abc',
        'http://user@localhost:3000.evil.example/abc',
        `${ORIGIN}/a/b`,
        'http://user:pw@localhost:3000/abc',
        'http://user@localhost:3000/abc',
        `${ORIGIN}/`,
        `${ORIGIN}`,
        'ftp://localhost:3000/abc',
        'not a url',
        'abc',
        '',
      ];
      for (const shortUrl of refused) {
        const error = expectContract(await expand({ shortUrl }), 400);
        expect(
          error.errors?.map((e) => e.field),
          shortUrl,
        ).toEqual(['query.shortUrl']);
      }
    });

    it('answers 400 for neither or both parameters and for a keyword that breaks the rule', async () => {
      expect(expectContract(await expand({}), 400).errors?.map((e) => e.field)).toEqual(['query']);
      expect(
        expectContract(
          await expand({ keyword: 'abc', shortUrl: `${ORIGIN}/abc` }),
          400,
        ).errors?.map((e) => e.field),
      ).toEqual(['query']);
      for (const keyword of ['a b', '', 'admin']) {
        expect(expectContract(await expand({ keyword }), 400).errors?.map((e) => e.field)).toEqual([
          'query.keyword',
        ]);
      }
      expectContract(await send('GET', '/links/expand?keyword=abc&extra=1', ann.key), 400);
      expectContract(await expand({ keyword: 'abc' }, {}), 401);
    });

    it('is not taken for an id', async () => {
      await seed(ann, { keyword: 'abc' });
      expectContract(await send('GET', '/links/expand', ann.key), 400);
    });
  });

  describe('unknown routes and the OpenAPI document', () => {
    it('answers Problem Details for an action endpoint, a JSONP callback and unknown paths', async () => {
      const link = await seed(ann);
      for (const [method, url] of [
        ['GET', `/links/${link.id}/delete`],
        ['POST', `/links/${link.id}/delete`],
        ['GET', `/links/${link.id}?callback=run`],
        ['GET', '/links/expand/extra'],
        ['POST', '/action'],
      ] as const) {
        const response = await send(method, url, session(ann));
        if (url.includes('?callback')) {
          // A strict query refuses the JSONP callback; the answer is Problem Details, not script.
          expectContract(response, 400);
          expect(response.body).not.toContain('run(');
          continue;
        }
        expectContract(response, 404);
      }
      expect(await count()).toBe(1);
    });

    it('is valid and lists the endpoints with their schemas', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      const result = await validate(JSON.parse(response.body) as never);
      expect(result.valid).toBe(true);
      const document = response.json<{
        paths: Record<
          string,
          Record<
            string,
            {
              tags?: string[];
              requestBody?: unknown;
              parameters?: {
                name: string;
                in: string;
                schema?: { type?: string; minimum?: number };
              }[];
              responses: Record<string, unknown>;
            }
          >
        >;
        components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
      }>();
      const operation = (path: string, method: string) => document.paths[path]?.[method];
      expect(Object.keys(document.paths['/links'] ?? {}).sort()).toEqual(['get', 'post']);
      expect(Object.keys(document.paths['/links/{id}'] ?? {}).sort()).toEqual([
        'delete',
        'get',
        'patch',
      ]);
      expect(Object.keys(document.paths['/links/expand'] ?? {})).toEqual(['get']);
      for (const [path, method] of [
        ['/links', 'post'],
        ['/links/{id}', 'get'],
        ['/links/{id}', 'patch'],
        ['/links/{id}', 'delete'],
        ['/links/expand', 'get'],
      ] as const) {
        expect(operation(path, method)?.tags).toEqual(['links']);
      }
      expect(Object.keys(operation('/links', 'post')?.responses ?? {})).toEqual(
        expect.arrayContaining(['200', '201']),
      );
      expect(operation('/links', 'post')?.requestBody).toBeDefined();
      expect(operation('/links/{id}', 'patch')?.requestBody).toBeDefined();
      expect(operation('/links/{id}', 'delete')?.responses).toHaveProperty('204');
      const idParameter = operation('/links/{id}', 'get')?.parameters?.[0];
      expect(idParameter).toMatchObject({ name: 'id', in: 'path' });
      expect(idParameter?.schema).toMatchObject({ type: 'integer', minimum: 1 });
      expect(
        operation('/links/expand', 'get')
          ?.parameters?.map((p) => p.name)
          .sort(),
      ).toEqual(['keyword', 'shortUrl']);
      expect(document.components.schemas['Link']?.properties).not.toHaveProperty('ip');
    });
  });

  it('keeps the shape of the link object across routes', async () => {
    const link = await seed(ann, { keyword: 'shape' });
    const read: LinkBody = expectContract(
      await send('GET', `/links/${link.id}`, ann.key),
      200,
      linkSchema,
    );
    expect(Object.keys(read).sort()).toEqual([
      'clickCount',
      'createdAt',
      'createdBy',
      'id',
      'keyword',
      'shortUrl',
      'title',
      'updatedAt',
      'url',
    ]);
    expect(
      problemSchema.safeParse(expectContract(await send('GET', '/links/999999', ann.key), 404))
        .success,
    ).toBe(true);
  });
});
