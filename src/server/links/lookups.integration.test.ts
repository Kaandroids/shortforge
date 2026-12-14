import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { usernamesById } from '../accounts/index.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createTestUser } from '../test/accounts.js';
import {
  createLinks,
  findByKeyword,
  findByUrl,
  getLinkById,
  incrementClickCount,
  isKeywordAvailable,
} from './index.js';

const actor = { id: 'operator', username: 'operator' };

describe.skipIf(skipWithoutDatabase)('link lookups against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
    setLogger(captureLogger().logger);
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    await db.execute(sql`DELETE FROM users`);
  });

  const links = () =>
    createLinks({
      db,
      config: testConfig({ ALLOW_DUPLICATE_URLS: 'true' }),
      fetchTitle: () => Promise.resolve(null),
    });

  describe('findByKeyword', () => {
    it('is exact and case-sensitive', async () => {
      const { link } = await links().createLink(
        { url: 'https://e.co/1', keyword: 'Abc' },
        { actor },
      );
      expect(await findByKeyword(db, 'Abc')).toEqual({ id: link.id, url: 'https://e.co/1' });
      expect(await findByKeyword(db, 'abc')).toBeUndefined();
      expect(await findByKeyword(db, 'ABC')).toBeUndefined();
      expect(await findByKeyword(db, 'Ab')).toBeUndefined();
    });

    it('answers undefined for a string that fails the keyword rule', async () => {
      await links().createLink({ url: 'https://e.co/1', keyword: 'abc' }, { actor });
      for (const keyword of ['', 'a b', 'abc/', 'abc%', 'a'.repeat(101), "abc' OR '1'='1"]) {
        expect(await findByKeyword(db, keyword)).toBeUndefined();
      }
    });
  });

  describe('findByUrl', () => {
    it('lists every link with the normalised URL, oldest first, with the creator', async () => {
      const user = await createTestUser(db);
      const l = links();
      const second = await l.createLink(
        { url: 'https://example.com/a', keyword: 'second' },
        { actor, createdAt: new Date('2021-01-01T00:00:00Z') },
      );
      const first = await l.createLink(
        { url: 'https://EXAMPLE.com:443/a', keyword: 'first' },
        {
          actor: { id: user.id, username: user.username },
          createdAt: new Date('2020-01-01T00:00:00Z'),
        },
      );
      await l.createLink({ url: 'https://example.com/a#x', keyword: 'other' }, { actor });
      expect(await findByUrl(db, ' https://example.com./a ')).toEqual([
        {
          id: first.link.id,
          keyword: 'first',
          createdAt: first.link.createdAt,
          createdBy: user.id,
        },
        {
          id: second.link.id,
          keyword: 'second',
          createdAt: second.link.createdAt,
          createdBy: null,
        },
      ]);
    });

    it('answers an empty list for an invalid URL and for an unknown one', async () => {
      await links().createLink({ url: 'https://e.co/1' }, { actor });
      expect(await findByUrl(db, 'not a url')).toEqual([]);
      expect(await findByUrl(db, 'ftp://e.co/1')).toEqual([]);
      expect(await findByUrl(db, 'https://e.co/2')).toEqual([]);
    });
  });

  describe('getLinkById', () => {
    it('answers the link or nothing', async () => {
      const { link } = await links().createLink({ url: 'https://e.co/1', title: 'T' }, { actor });
      expect(await getLinkById(db, link.id)).toEqual(link);
      expect(await getLinkById(db, link.id + 1000)).toBeUndefined();
    });
  });

  describe('incrementClickCount', () => {
    it('adds one by default and `by` when given, inside the transaction', async () => {
      const { link } = await links().createLink(
        { url: 'https://e.co/1' },
        { actor, clickCount: 5 },
      );
      await db.transaction(async (tx) => {
        expect(await incrementClickCount(tx, link.id)).toBe(true);
        expect(await incrementClickCount(tx, link.id, 10)).toBe(true);
      });
      expect((await getLinkById(db, link.id))?.clickCount).toBe(16);
    });

    it('leaves the count when the transaction rolls back', async () => {
      const { link } = await links().createLink({ url: 'https://e.co/1' }, { actor });
      await expect(
        db.transaction(async (tx) => {
          await incrementClickCount(tx, link.id, 3);
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');
      expect((await getLinkById(db, link.id))?.clickCount).toBe(0);
    });

    it('answers false for an unknown link and refuses an amount that is not a whole number of 1 or more', async () => {
      const { link } = await links().createLink({ url: 'https://e.co/1' }, { actor });
      await db.transaction(async (tx) => {
        expect(await incrementClickCount(tx, link.id + 1000)).toBe(false);
        for (const by of [0, -1, 1.5, Number.NaN, Infinity]) {
          await expect(incrementClickCount(tx, link.id, by)).rejects.toThrow(TypeError);
        }
      });
      expect((await getLinkById(db, link.id))?.clickCount).toBe(0);
    });
  });

  describe('isKeywordAvailable', () => {
    it('answers free, taken, reserved and invalid', async () => {
      await links().createLink({ url: 'https://e.co/1', keyword: 'taken' }, { actor });
      expect(await isKeywordAvailable(db, 'free')).toBe('free');
      expect(await isKeywordAvailable(db, 'taken')).toBe('taken');
      expect(await isKeywordAvailable(db, 'TAKEN')).toBe('free');
      expect(await isKeywordAvailable(db, 'Admin')).toBe('reserved');
      expect(await isKeywordAvailable(db, '.well-known')).toBe('reserved');
      expect(await isKeywordAvailable(db, 'a.b')).toBe('invalid');
      expect(await isKeywordAvailable(db, '')).toBe('invalid');
      expect(await isKeywordAvailable(db, 'a'.repeat(101))).toBe('invalid');
    });
  });

  describe('usernamesById of accounts', () => {
    it('maps ids to names and leaves out an id with no user', async () => {
      const a = await createTestUser(db, { username: 'alice' });
      const b = await createTestUser(db, { username: 'bob' });
      const ghost = '5b0b3d57-0a53-4a43-9e49-1a8e1f5c8a11';
      const names = await usernamesById(db, [a.id, b.id, a.id, ghost]);
      expect([...names.entries()].sort()).toEqual(
        [
          [a.id, 'alice'],
          [b.id, 'bob'],
        ].sort(),
      );
      expect((await usernamesById(db, [])).size).toBe(0);
    });
  });
});
