import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { problemSchema } from '../../shared/problem.js';
import { OPERATOR } from '../accounts/index.js';
import {
  createLinks,
  LinkRefusal,
  type CreateLinkInput,
  type Links,
  type LinksDeps,
  type RefusalCode,
} from './index.js';
import { runMigrations, setLogger, type Config, type Db } from '../operations/index.js';
import { stubAuthenticate } from '../test/auth.js';
import { buildTestApp } from '../test/app.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createTestUser } from '../test/accounts.js';
import { createTestLink } from '../test/links.js';

describe.skipIf(skipWithoutDatabase)('createLink against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let log: ReturnType<typeof captureLogger>;
  let userId: string;
  let actor: { id: string; username: string };

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    log = captureLogger();
    setLogger(log.logger);
    await db.execute(sql`DELETE FROM links`);
    await db.execute(sql`DELETE FROM users`);
    const user = await createTestUser(db);
    userId = user.id;
    actor = { id: user.id, username: user.username };
  });

  const fetcher = (title: string | null = null) =>
    vi.fn<(url: string) => Promise<string | null>>(() => Promise.resolve(title));

  function build(
    overrides: Record<string, string> = {},
    deps: Partial<Omit<LinksDeps, 'db' | 'config'>> = {},
  ): { links: Links; config: Config; fetchTitle: ReturnType<typeof fetcher> } {
    const config = testConfig(overrides);
    const fetchTitle = fetcher();
    const links = createLinks({ db, config, fetchTitle, ...deps });
    return { links, config, fetchTitle };
  }

  const count = async (): Promise<number> => {
    const result = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM links`);
    return Number(result.rows[0]?.n);
  };

  /** The refusal that `createLink` throws, as its code, status and field. */
  async function refusalOf(links: Links, input: CreateLinkInput) {
    const error = await links.createLink(input, { actor }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(LinkRefusal);
    const refusal = error as LinkRefusal;
    return {
      code: refusal.code,
      status: refusal.status,
      field: refusal.errors?.[0]?.field,
      message: refusal.errors?.[0]?.message,
    };
  }

  describe('the rules', () => {
    it.each<[string, CreateLinkInput, RefusalCode, number, string]>([
      ['no scheme', { url: 'example.com/a' }, 'url_scheme', 400, 'url'],
      ['ftp', { url: 'ftp://example.com/a' }, 'url_scheme', 400, 'url'],
      ['javascript', { url: 'javascript:alert(1)' }, 'url_scheme', 400, 'url'],
      ['an empty URL', { url: '  ' }, 'url_invalid', 400, 'url'],
      ['a space', { url: 'https://example.com/a b' }, 'url_invalid', 400, 'url'],
      ['credentials', { url: 'https://u:p@example.com/' }, 'url_invalid', 400, 'url'],
      ['a long URL', { url: `https://e.co/${'a'.repeat(2040)}` }, 'url_too_long', 400, 'url'],
      ['the site itself', { url: 'http://LOCALHOST:8080/x' }, 'short_url_loop', 400, 'url'],
      [
        'an invalid keyword',
        { url: 'https://e.co/', keyword: 'a.b' },
        'keyword_invalid',
        400,
        'keyword',
      ],
      [
        'a long keyword',
        { url: 'https://e.co/', keyword: 'a'.repeat(101) },
        'keyword_invalid',
        400,
        'keyword',
      ],
      [
        'an empty keyword',
        { url: 'https://e.co/', keyword: '' },
        'keyword_invalid',
        400,
        'keyword',
      ],
      [
        'a reserved keyword',
        { url: 'https://e.co/', keyword: 'Admin' },
        'keyword_reserved',
        400,
        'keyword',
      ],
      [
        'a dot keyword',
        { url: 'https://e.co/', keyword: '.well-known' },
        'keyword_reserved',
        400,
        'keyword',
      ],
      [
        'a long title',
        { url: 'https://e.co/', title: 'a'.repeat(1001) },
        'title_too_long',
        400,
        'title',
      ],
      [
        'a huge title',
        { url: 'https://e.co/', title: 'a'.repeat(4001) },
        'title_too_long',
        400,
        'title',
      ],
    ])('refuses %s and stores nothing', async (_name, input, code, status, field) => {
      const { links, fetchTitle } = build();
      const refusal = await refusalOf(links, input);
      expect(refusal).toMatchObject({ code, status, field });
      expect(refusal.message).toBeTruthy();
      expect(await count()).toBe(0);
      expect(fetchTitle).not.toHaveBeenCalled();
      expect(log.lines.some((line) => line['event'] === 'link.created')).toBe(false);
    });

    it('refuses a taken keyword with a 409 before any title is fetched', async () => {
      const { links, fetchTitle } = build();
      await createTestLink(links, actor, { keyword: 'taken1', title: 'x' });
      const refusal = await refusalOf(links, { url: 'https://e.co/other', keyword: 'taken1' });
      expect(refusal).toMatchObject({ code: 'keyword_taken', status: 409, field: 'keyword' });
      expect(await count()).toBe(1);
      expect(fetchTitle).not.toHaveBeenCalled();
    });

    it('refuses an IP-literal URL equal to one of the site own addresses', async () => {
      const ownAddresses = vi.fn(() => Promise.resolve(['203.0.113.7', '2001:db8::1']));
      const { links } = build({}, { ownAddresses });
      for (const url of ['http://203.0.113.7/x', 'https://[2001:DB8:0::1]:8443/x']) {
        expect(await refusalOf(links, { url })).toMatchObject({ code: 'short_url_loop' });
      }
      expect(ownAddresses).toHaveBeenCalledTimes(2);
      await links.createLink({ url: 'http://203.0.113.8/x' }, { actor });
      await links.createLink({ url: 'https://example.test/x' }, { actor });
      // Only an IP literal asks for the addresses
      expect(ownAddresses).toHaveBeenCalledTimes(3);
      expect(await count()).toBe(2);
    });

    it('compares IPv4-mapped IPv6 literals as IPv4 on both sides', async () => {
      const v4 = build({}, { ownAddresses: () => Promise.resolve(['203.0.113.7']) });
      for (const url of ['http://[::ffff:203.0.113.7]/x', 'http://[::ffff:cb00:7107]/x']) {
        expect(await refusalOf(v4.links, { url })).toMatchObject({ code: 'short_url_loop' });
      }
      const mapped = build({}, { ownAddresses: () => Promise.resolve(['::ffff:203.0.113.7']) });
      for (const url of ['http://203.0.113.7/x', 'http://[::ffff:cb00:7107]/x']) {
        expect(await refusalOf(mapped.links, { url })).toMatchObject({ code: 'short_url_loop' });
      }
      expect(await count()).toBe(0);
    });

    it('stores the URL trimmed and otherwise as given, and the keyword as given', async () => {
      const { links } = build();
      const { link } = await links.createLink(
        { url: '  HTTP://Example.COM:80/A/../b?Q=1#Frag  ', keyword: 'MixedCase' },
        { actor },
      );
      expect(link.url).toBe('HTTP://Example.COM:80/A/../b?Q=1#Frag');
      expect(link.keyword).toBe('MixedCase');
      const stored = await db.execute<{ url: string; url_normalized: string }>(
        sql`SELECT url, url_normalized FROM links`,
      );
      expect(stored.rows).toEqual([
        {
          url: 'HTTP://Example.COM:80/A/../b?Q=1#Frag',
          url_normalized: 'http://example.com/A/../b?Q=1#Frag',
        },
      ]);
    });

    it('keeps abc and ABC as two links and accepts - and _', async () => {
      const { links } = build();
      const a = await links.createLink({ url: 'https://e.co/1', keyword: 'abc' }, { actor });
      const b = await links.createLink({ url: 'https://e.co/2', keyword: 'ABC' }, { actor });
      const c = await links.createLink({ url: 'https://e.co/3', keyword: 'a-b_c' }, { actor });
      expect([a, b, c].map((r) => r.outcome)).toEqual(['created', 'created', 'created']);
      expect(new Set([a.link.id, b.link.id]).size).toBe(2);
      expect(c.link.keyword).toBe('a-b_c');
    });

    it('treats an absent and a null keyword alike: both generate one', async () => {
      const { links } = build();
      const a = await links.createLink({ url: 'https://e.co/1' }, { actor });
      const b = await links.createLink({ url: 'https://e.co/2', keyword: null }, { actor });
      expect(a.link.keyword).toMatch(/^[a-z0-9]{6}$/);
      expect(b.link.keyword).toMatch(/^[a-z0-9]{6}$/);
    });
  });

  describe('duplicate URLs', () => {
    it('answers the existing link when duplicates are off, ignoring keyword and title', async () => {
      const { links, fetchTitle } = build();
      const first = await links.createLink(
        { url: 'https://example.com/a', keyword: 'one' },
        { actor },
      );
      log.lines.length = 0;
      for (const url of [
        'https://example.com/a',
        'https://EXAMPLE.com:443/a',
        'https://example.com./a',
        ' https://example.com/a ',
      ]) {
        const again = await links.createLink({ url, keyword: 'two', title: 'other' }, { actor });
        expect(again.outcome).toBe('existing');
        expect(again.link).toEqual(first.link);
      }
      expect(await count()).toBe(1);
      // The first creation fetched once; none of the repeats did, and none wrote an event
      expect(fetchTitle).toHaveBeenCalledTimes(1);
      expect(log.lines.some((line) => line['event'] === 'link.created')).toBe(false);
    });

    it('treats /a and /a#x as two URLs', async () => {
      const { links } = build();
      await links.createLink({ url: 'https://example.com/a' }, { actor });
      const other = await links.createLink({ url: 'https://example.com/a#x' }, { actor });
      expect(other.outcome).toBe('created');
      expect(await count()).toBe(2);
    });

    it('creates two links for one URL when duplicates are on', async () => {
      const { links } = build({ ALLOW_DUPLICATE_URLS: 'true' });
      const a = await links.createLink({ url: 'https://example.com/a' }, { actor });
      const b = await links.createLink({ url: 'https://example.com/a' }, { actor });
      expect([a.outcome, b.outcome]).toEqual(['created', 'created']);
      expect(a.link.id).not.toBe(b.link.id);
      expect(await count()).toBe(2);
    });

    it('answers the oldest link when duplicates exist and the setting is turned off', async () => {
      const on = build({ ALLOW_DUPLICATE_URLS: 'true' });
      const old = await on.links.createLink(
        { url: 'https://example.com/a' },
        { actor, createdAt: new Date('2020-01-01T00:00:00Z') },
      );
      await on.links.createLink({ url: 'https://example.com/a' }, { actor });
      const off = build();
      const answer = await off.links.createLink({ url: 'https://example.com/a' }, { actor });
      expect(answer).toMatchObject({ outcome: 'existing', link: { id: old.link.id } });
    });

    it('creates one link when many creations of one URL run at once', async () => {
      const { links } = build();
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          links.createLink({ url: 'https://race.example/a' }, { actor }),
        ),
      );
      expect(await count()).toBe(1);
      expect(results.filter((r) => r.outcome === 'created')).toHaveLength(1);
      expect(new Set(results.map((r) => r.link.id)).size).toBe(1);
      expect(log.lines.filter((line) => line['event'] === 'link.created')).toHaveLength(1);
    });

    it('does not lock or look up with duplicates on: concurrent creations all succeed', async () => {
      const { links } = build({ ALLOW_DUPLICATE_URLS: 'true' });
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          links.createLink({ url: 'https://race.example/b' }, { actor }),
        ),
      );
      expect(results.every((r) => r.outcome === 'created')).toBe(true);
      expect(await count()).toBe(6);
    });
  });

  describe('random keywords', () => {
    it('draws KEYWORD_LENGTH lower case letters and digits', async () => {
      const { links } = build({ KEYWORD_LENGTH: '9' });
      for (let i = 0; i < 5; i++) {
        const { link } = await links.createLink({ url: `https://e.co/${i}` }, { actor });
        expect(link.keyword).toMatch(/^[a-z0-9]{9}$/);
      }
    });

    it('asks the generator for the configured length', async () => {
      const randomKeyword = vi.fn(() => 'abc12');
      const { links } = build({ KEYWORD_LENGTH: '5' }, { randomKeyword });
      await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(randomKeyword).toHaveBeenCalledWith(5);
    });

    it('draws again after a collision: nine collisions, then success', async () => {
      const { links } = build();
      await createTestLink(links, actor, { keyword: 'taken' });
      let calls = 0;
      const generator = (): string => (++calls <= 9 ? 'taken' : 'fresh1');
      const again = build({}, { randomKeyword: generator });
      const { link } = await again.links.createLink({ url: 'https://e.co/new' }, { actor });
      expect(link.keyword).toBe('fresh1');
      expect(calls).toBe(10);
    });

    it('fails with a 503 after ten collisions and stores nothing', async () => {
      const { links } = build();
      await createTestLink(links, actor, { keyword: 'taken' });
      let calls = 0;
      const again = build({}, { randomKeyword: () => (++calls, 'taken') });
      const error = await again.links
        .createLink({ url: 'https://e.co/new' }, { actor })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ slug: 'unavailable', status: 503 });
      expect((error as Error).message).toBe(
        'No free keyword was found. Try again, or choose a keyword.',
      );
      expect(calls).toBe(10);
      expect(await count()).toBe(1);
    });

    it('counts a reserved draw as an attempt and never stores it', async () => {
      let calls = 0;
      const nine = build(
        { KEYWORD_LENGTH: '5' },
        { randomKeyword: () => (++calls <= 9 ? 'setup' : 'ok123') },
      );
      const { link } = await nine.links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(link.keyword).toBe('ok123');
      expect(calls).toBe(10);

      let reserved = 0;
      const ten = build({ KEYWORD_LENGTH: '6' }, { randomKeyword: () => (++reserved, 'assets') });
      await expect(
        ten.links.createLink({ url: 'https://e.co/2' }, { actor }),
      ).rejects.toMatchObject({
        status: 503,
      });
      expect(reserved).toBe(10);
      expect(await count()).toBe(1);
    });

    it('lets two concurrent creations that draw the same keyword both succeed', async () => {
      let calls = 0;
      const { links } = build(
        {},
        { randomKeyword: () => (calls++ < 2 ? 'samekey' : `k${calls}`.padEnd(6, 'x')) },
      );
      const [a, b] = await Promise.all([
        links.createLink({ url: 'https://e.co/a' }, { actor }),
        links.createLink({ url: 'https://e.co/b' }, { actor }),
      ]);
      expect([a.outcome, b.outcome]).toEqual(['created', 'created']);
      expect(new Set([a.link.keyword, b.link.keyword]).size).toBe(2);
      expect([a.link.keyword, b.link.keyword]).toContain('samekey');
      expect(await count()).toBe(2);
    });

    it('answers a lost race on a given keyword as keyword_taken', async () => {
      // The early check passes, then another request takes the keyword before the insert.
      const { links } = build();
      const other = build();
      const slowFetch = vi.fn(async () => {
        await other.links.createLink({ url: 'https://e.co/rival', keyword: 'race' }, { actor });
        return null;
      });
      const racing = build({}, { fetchTitle: slowFetch });
      await expect(
        racing.links.createLink({ url: 'https://e.co/mine', keyword: 'race' }, { actor }),
      ).rejects.toMatchObject({ code: 'keyword_taken', status: 409 });
      expect(await count()).toBe(1);
      void links;
    });
  });

  describe('the title', () => {
    it('cleans a given title and does not fetch', async () => {
      const { links, fetchTitle } = build();
      const { link } = await links.createLink(
        { url: 'https://e.co/1', title: '  <b>Hello</b>\n  <i>there</i> ' },
        { actor },
      );
      expect(link.title).toBe('Hello there');
      expect(fetchTitle).not.toHaveBeenCalled();
    });

    it('keeps 0 as an ordinary title', async () => {
      const { links, fetchTitle } = build();
      const { link } = await links.createLink({ url: 'https://e.co/1', title: '0' }, { actor });
      expect(link.title).toBe('0');
      expect(fetchTitle).not.toHaveBeenCalled();
    });

    it('fetches the title when none is given or it is empty after cleaning', async () => {
      const fetchTitle = fetcher('Fetched title');
      const { links } = build({}, { fetchTitle });
      const a = await links.createLink({ url: 'https://e.co/1' }, { actor });
      const b = await links.createLink({ url: 'https://e.co/2', title: '<b></b>' }, { actor });
      const c = await links.createLink({ url: 'https://e.co/3', title: null }, { actor });
      expect([a, b, c].map((r) => r.link.title)).toEqual([
        'Fetched title',
        'Fetched title',
        'Fetched title',
      ]);
      expect(fetchTitle.mock.calls.map(([url]) => url)).toEqual([
        'https://e.co/1',
        'https://e.co/2',
        'https://e.co/3',
      ]);
    });

    it('fetches after every check and never inside a transaction', async () => {
      const open: number[] = [];
      const fetchTitle = vi.fn(async () => {
        const result = await db.execute<{ n: string }>(sql`
          SELECT count(*) AS n FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND state LIKE 'idle in transaction%'`);
        open.push(Number(result.rows[0]?.n));
        return 'T';
      });
      const { links } = build({}, { fetchTitle });
      await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(open).toEqual([0]);
    });

    it('uses the URL when the fetch finds no title, and nothing with skipTitleFetch', async () => {
      const { links, fetchTitle } = build();
      const plain = await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(plain.link.title).toBe('https://e.co/1');
      expect(fetchTitle).toHaveBeenCalledTimes(1);
      const skipped = await links.createLink(
        { url: 'https://e.co/2' },
        { actor, skipTitleFetch: true },
      );
      expect(skipped.link.title).toBeNull();
      expect(fetchTitle).toHaveBeenCalledTimes(1);
      const given = await links.createLink(
        { url: 'https://e.co/3', title: 'T' },
        { actor, skipTitleFetch: true },
      );
      expect(given.link.title).toBe('T');
    });

    it('cuts a URL used as the title to the 1,000 characters a title may have', async () => {
      const { links } = build();
      const url = `https://e.co/${'😀'.repeat(1500)}`;
      const { link } = await links.createLink({ url }, { actor });
      expect(link.url).toBe(url);
      expect(Array.from(link.title ?? '')).toHaveLength(1000);
      expect(url.startsWith(link.title ?? 'x')).toBe(true);
    });

    it('cuts a fetched title that is too long', async () => {
      const { links } = build({}, { fetchTitle: fetcher('x'.repeat(1500)) });
      const { link } = await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(link.title).toBe('x'.repeat(1000));
    });

    it('uses the URL when the fetcher answers an empty string', async () => {
      const { links } = build({}, { fetchTitle: fetcher('') });
      const { link } = await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(link.title).toBe('https://e.co/1');
    });
  });

  describe('a caller transaction', () => {
    it('reads and writes inside it, and fetches nothing', async () => {
      const { links, fetchTitle } = build();
      await db.transaction(async (tx) => {
        const first = await links.createLink(
          { url: 'https://e.co/1', keyword: 'inner' },
          { actor, tx },
        );
        expect(first.link.title).toBe('https://e.co/1');
        // The lookups see the link of the same, uncommitted, transaction
        const again = await links.createLink({ url: 'https://EXAMPLE.test/' }, { actor, tx });
        const same = await links.createLink({ url: 'https://example.test:443/' }, { actor, tx });
        expect(same).toMatchObject({ outcome: 'existing', link: { id: again.link.id } });
        await expect(
          links.createLink({ url: 'https://e.co/2', keyword: 'inner' }, { actor, tx }),
        ).rejects.toMatchObject({ code: 'keyword_taken' });
        // Not visible outside before the commit
        expect(await count()).toBe(0);
      });
      expect(await count()).toBe(2);
      expect(fetchTitle).not.toHaveBeenCalled();
    });

    it('keeps the title null with skipTitleFetch', async () => {
      const { links } = build();
      await db.transaction(async (tx) => {
        const { link } = await links.createLink(
          { url: 'https://e.co/1' },
          { actor, tx, skipTitleFetch: true },
        );
        expect(link.title).toBeNull();
      });
    });

    it('leaves the transaction usable after a failure', async () => {
      const { links } = build();
      await db.transaction(async (tx) => {
        await links.createLink({ url: 'https://e.co/1', keyword: 'before' }, { actor, tx });
        // A database error (no such user) inside the savepoint
        await expect(
          links.createLink(
            { url: 'https://e.co/2', keyword: 'bad' },
            { actor, tx, createdBy: randomUUID() },
          ),
        ).rejects.toBeInstanceOf(Error);
        // Ten collisions: a 503 inside the savepoint
        const colliding = build({}, { randomKeyword: () => 'before' });
        await expect(
          colliding.links.createLink({ url: 'https://e.co/3' }, { actor, tx }),
        ).rejects.toMatchObject({ status: 503 });
        await links.createLink({ url: 'https://e.co/4', keyword: 'after' }, { actor, tx });
      });
      const keywords = await db.execute<{ keyword: string }>(
        sql`SELECT keyword FROM links ORDER BY id`,
      );
      expect(keywords.rows.map((r) => r.keyword)).toEqual(['before', 'after']);
    });

    it('rolls the link back with the caller transaction', async () => {
      const { links } = build();
      await expect(
        db.transaction(async (tx) => {
          await links.createLink({ url: 'https://e.co/1' }, { actor, tx });
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');
      expect(await count()).toBe(0);
    });

    it('stores createdAt and clickCount as given, and updatedAt equal to createdAt', async () => {
      const { links } = build();
      const createdAt = new Date('2019-05-06T07:08:09.123Z');
      await db.transaction(async (tx) => {
        await links.createLink({ url: 'https://e.co/1' }, { actor, tx, createdAt, clickCount: 42 });
      });
      const outside = await links.createLink(
        { url: 'https://e.co/2' },
        { actor, createdAt, clickCount: 7 },
      );
      expect(outside.link).toMatchObject({ clickCount: 7, createdAt, updatedAt: createdAt });
      const rows = await db.execute<{
        click_count: string;
        created_at: string;
        updated_at: string;
      }>(sql`SELECT click_count, created_at, updated_at FROM links ORDER BY id`);
      expect(
        rows.rows.map((r) => [
          Number(r.click_count),
          new Date(r.created_at),
          new Date(r.updated_at),
        ]),
      ).toEqual([
        [42, createdAt, createdAt],
        [7, createdAt, createdAt],
      ]);
    });

    it('defaults the times to now and the click count to 0', async () => {
      const { links } = build();
      const before = Date.now();
      const { link } = await links.createLink({ url: 'https://e.co/1' }, { actor });
      expect(link.clickCount).toBe(0);
      expect(link.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5);
      expect(link.updatedAt).toEqual(link.createdAt);
    });

    it('refuses a click count that is not a whole number of 0 or more', async () => {
      const { links } = build();
      for (const clickCount of [-1, 1.5, Number.NaN, 2 ** 60]) {
        await expect(
          links.createLink({ url: 'https://e.co/1' }, { actor, clickCount }),
        ).rejects.toThrow(TypeError);
      }
      expect(await count()).toBe(0);
    });
  });

  describe('the creator', () => {
    const creatorOf = async (id: number): Promise<string | null> => {
      const rows = await db.execute<{ created_by: string | null }>(
        sql`SELECT created_by FROM links WHERE id = ${id}`,
      );
      return rows.rows[0]?.created_by ?? null;
    };

    it('is the acting user', async () => {
      const { links } = build();
      const { link } = await links.createLink(
        { url: 'https://e.co/1' },
        { actor: { id: userId, username: 'x' } },
      );
      expect(link.createdBy).toBe(userId);
      expect(await creatorOf(link.id)).toBe(userId);
    });

    it('is NULL for the operator and for createdBy null, and createdBy wins over the actor', async () => {
      const { links } = build();
      const op = await links.createLink({ url: 'https://e.co/1' }, { actor: OPERATOR });
      const none = await links.createLink(
        { url: 'https://e.co/2' },
        { actor: { id: userId, username: 'x' }, createdBy: null },
      );
      const other = (await createTestUser(db)).id;
      const given = await links.createLink(
        { url: 'https://e.co/3' },
        { actor: OPERATOR, createdBy: other },
      );
      expect(await creatorOf(op.link.id)).toBeNull();
      expect(await creatorOf(none.link.id)).toBeNull();
      expect(await creatorOf(given.link.id)).toBe(other);
    });

    it('is emptied when the user is deleted, and the link stays', async () => {
      const { links } = build();
      const { link } = await links.createLink(
        { url: 'https://e.co/1' },
        { actor: { id: userId, username: 'x' } },
      );
      await db.execute(sql`DELETE FROM users WHERE id = ${userId}`);
      expect(await count()).toBe(1);
      expect(await creatorOf(link.id)).toBeNull();
    });
  });

  describe('the audit event', () => {
    it('names the actor, the link id and the keyword, and never the URL or the title', async () => {
      const { links } = build();
      const { link } = await links.createLink(
        { url: 'https://secret-host.example/private?token=zzz', title: 'Private title' },
        { actor: { id: userId, username: 'alice' }, requestId: 'req-1' },
      );
      const events = log.lines.filter((line) => line['event'] === 'link.created');
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorId: userId,
        actorUsername: 'alice',
        requestId: 'req-1',
        linkId: link.id,
        keyword: link.keyword,
      });
      const text = JSON.stringify(log.lines);
      expect(text).not.toContain('secret-host');
      expect(text).not.toContain('token=zzz');
      expect(text).not.toContain('Private title');
    });

    it('is not written with audit false', async () => {
      const { links } = build();
      await links.createLink({ url: 'https://e.co/1' }, { actor, audit: false });
      expect(log.lines.some((line) => line['event'] === 'link.created')).toBe(false);
      expect(await count()).toBe(1);
    });
  });

  describe('database errors', () => {
    it('reach the catch-all as a 500 with a request id and no database text', async () => {
      const { links } = build();
      const { app, lines } = await buildTestApp({
        authenticate: stubAuthenticate,
        features: [
          {
            name: 'probe',
            routes: (scope) => {
              scope.get(
                '/links-probe',
                { schema: { summary: 'Fails in the database', response: { 200: z.object({}) } } },
                async () => {
                  // The creator does not exist: the database refuses with a foreign key error.
                  await links.createLink(
                    { url: 'https://probe-host.example/x', keyword: 'probe-kw' },
                    { actor, createdBy: randomUUID() },
                  );
                  return {};
                },
              );
              return Promise.resolve();
            },
          },
        ],
      });
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/links-probe',
        headers: { authorization: 'Bearer test-key' },
      });
      await app.close();
      expect(response.statusCode).toBe(500);
      const body = problemSchema.parse(response.json());
      expect(body.type).toBe('urn:shortforge:problem:server-error');
      expect(body.requestId).toBe(response.headers['x-request-id']);
      expect(response.body).not.toMatch(/links_|violates|constraint|INSERT|probe-host/);
      const logged = JSON.stringify(lines);
      expect(logged).not.toContain('INSERT');
      expect(logged).not.toContain('probe-host');
      expect(await count()).toBe(0);
    });
  });
});
