import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';

const argonHash = ['$argon2id', 'v=19', 'm=19456,t=2,p=1', 'YWJj', 'YWJj'].join('$');
const now = '2026-01-01T00:00:00Z';

describe.skipIf(skipWithoutDatabase)('the links table', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.database.pool.query('DELETE FROM links');
  });

  async function rows<T extends object>(query: string): Promise<T[]> {
    return (await testDb.database.pool.query<T>(query)).rows;
  }

  /** Inserts a row; the arguments override the valid defaults. */
  function insert(over: Record<string, string | number | null> = {}) {
    const row = {
      keyword: 'abc',
      url: 'https://example.com/',
      url_normalized: 'https://example.com/',
      title: null,
      created_at: now,
      updated_at: now,
      created_by: null,
      click_count: 0,
      ...over,
    };
    const names = Object.keys(row);
    return testDb.database.pool.query(
      `INSERT INTO links (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  }

  it('is created empty, with the designed columns and no IP address or user agent', async () => {
    expect(await rows('SELECT 1 FROM links')).toHaveLength(0);
    const columns = await rows<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'links'`,
    );
    expect(columns.map((c) => c.column_name).sort()).toEqual(
      [
        'click_count',
        'created_at',
        'created_by',
        'id',
        'keyword',
        'title',
        'updated_at',
        'url',
        'url_normalized',
      ].sort(),
    );
    const type = (name: string) => columns.find((c) => c.column_name === name)?.data_type;
    expect(type('id')).toBe('bigint');
    expect(type('click_count')).toBe('bigint');
    expect(type('created_by')).toBe('uuid');
  });

  it('gives no time column a default and the id an identity', async () => {
    const withDefault = await rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'links'
         AND data_type LIKE 'timestamp%' AND column_default IS NOT NULL`,
    );
    expect(withDefault).toEqual([]);
    const [id] = await rows<{ is_identity: string; identity_generation: string }>(
      `SELECT is_identity, identity_generation FROM information_schema.columns
       WHERE table_name = 'links' AND column_name = 'id'`,
    );
    expect(id).toEqual({ is_identity: 'YES', identity_generation: 'ALWAYS' });
  });

  it('has the constraints, the foreign key with SET NULL and the indexes', async () => {
    const constraints = await rows<{ conname: string; contype: string; def: string }>(
      `SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'links'::regclass`,
    );
    const byName = new Map(constraints.map((c) => [c.conname, c]));
    expect(byName.get('links_keyword_unique')?.contype).toBe('u');
    for (const name of [
      'links_keyword_format',
      'links_url_length',
      'links_url_scheme',
      'links_title_length',
      'links_click_count_nonnegative',
      'links_updated_after_created',
    ]) {
      expect(byName.get(name)?.contype, name).toBe('c');
    }
    const fk = byName.get('links_created_by_users_id_fk');
    expect(fk?.contype).toBe('f');
    expect(fk?.def).toContain('REFERENCES users(id)');
    expect(fk?.def).toContain('ON DELETE SET NULL');

    const indexes = await rows<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'links'`,
    );
    const def = (name: string) => indexes.find((i) => i.indexname === name)?.indexdef ?? '';
    expect(def('links_url_normalized_idx')).toContain('USING hash (url_normalized)');
    expect(def('links_url_normalized_idx')).not.toContain('UNIQUE');
    expect(def('links_created_at_idx')).toMatch(/USING btree \(created_at DESC, id DESC\)/);
    expect(def('links_click_count_idx')).toMatch(/USING btree \(click_count DESC, id DESC\)/);
    expect(def('links_created_by_idx')).toContain('USING btree (created_by)');
  });

  it('accepts a valid row and a keyword of 100 characters', async () => {
    await insert();
    await insert({ keyword: 'a'.repeat(100), url: 'https://example.com/2' });
    await insert({ keyword: 'A-b_9', title: 'x'.repeat(1000) });
    expect(await rows('SELECT 1 FROM links')).toHaveLength(3);
  });

  it.each([
    ['a keyword of 101 characters', { keyword: 'a'.repeat(101) }, 'links_keyword_format'],
    ['an empty keyword', { keyword: '' }, 'links_keyword_format'],
    ['a keyword with a dot', { keyword: 'a.b' }, 'links_keyword_format'],
    ['a keyword with a newline', { keyword: 'ab\n' }, 'links_keyword_format'],
    ['a keyword with a space', { keyword: 'a b' }, 'links_keyword_format'],
    ['a URL of 2,049 characters', { url: `https://e.co/${'a'.repeat(2036)}` }, 'links_url_length'],
    ['an empty URL', { url: '' }, 'links_url_length'],
    ['a URL that is not http or https', { url: 'ftp://example.com/' }, 'links_url_scheme'],
    ['a URL with no scheme', { url: 'example.com' }, 'links_url_scheme'],
    ['a title of 1,001 characters', { title: 'x'.repeat(1001) }, 'links_title_length'],
    ['a negative click count', { click_count: -1 }, 'links_click_count_nonnegative'],
    [
      'an update time before the creation time',
      { updated_at: '2025-12-31T00:00:00Z' },
      'links_updated_after_created',
    ],
  ])('refuses %s', async (_name, over, constraint) => {
    await expect(insert(over)).rejects.toMatchObject({ code: '23514', constraint });
    expect(await rows('SELECT 1 FROM links')).toHaveLength(0);
  });

  it('keeps keywords unique and case-sensitive', async () => {
    await insert({ keyword: 'abc' });
    await insert({ keyword: 'ABC', url: 'https://example.com/2' });
    await expect(insert({ keyword: 'abc' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'links_keyword_unique',
    });
  });

  it('counts the length of the URL and the title in characters, not bytes', async () => {
    // 2,048 four-byte characters are more than 8 KB, over the limit of a B-tree entry
    const url = `https://e.co/${'😀'.repeat(2048 - 13)}`;
    await insert({ url, url_normalized: url });
    await insert({ keyword: 'two', title: '😀'.repeat(1000) });
    expect(await rows('SELECT 1 FROM links')).toHaveLength(2);
  });

  it('sets created_by to NULL when the user is deleted', async () => {
    const pool = testDb.database.pool;
    const user = await pool.query<{ id: string }>(
      `INSERT INTO users (username, password_hash, created_at) VALUES ('owner', $1, now()) RETURNING id`,
      [argonHash],
    );
    const id = user.rows[0]?.id ?? '';
    await insert({ created_by: id });
    await expect(insert({ keyword: 'zzz', created_by: randomUUID() })).rejects.toMatchObject({
      code: '23503',
    });
    await pool.query('DELETE FROM users WHERE id = $1', [id]);
    expect(await rows<{ created_by: string | null }>('SELECT created_by FROM links')).toEqual([
      { created_by: null },
    ]);
  });

  it('can serve an equality lookup of url_normalized from the hash index', async () => {
    await insert();
    const client = await testDb.database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const plan = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM links WHERE url_normalized = 'https://example.com/'`,
      );
      await client.query('ROLLBACK');
      expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain(
        'links_url_normalized_idx',
      );
    } finally {
      client.release();
    }
  });
});
