import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';

const hash = '$argon2id$v=19$m=19456,t=2,p=1$YWJj$YWJj';
const tokenHash = 'a'.repeat(64);

describe.skipIf(skipWithoutDatabase)('users and sessions tables', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });

  async function rows<T extends object>(query: string): Promise<T[]> {
    return (await testDb.database.pool.query<T>(query)).rows;
  }

  it('creates both tables and no default user', async () => {
    const tables = await rows<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(tables.map((row) => row.table_name)).toEqual(
      expect.arrayContaining(['users', 'sessions', 'settings']),
    );
    expect(await rows(`SELECT 1 FROM users`)).toHaveLength(0);
    expect(await rows(`SELECT 1 FROM sessions`)).toHaveLength(0);
  });

  it('has the designed columns and no IP address or user agent column', async () => {
    const columns = await rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('users', 'sessions')`,
    );
    const names = (table: string): string[] =>
      columns
        .filter((c) => c.table_name === table)
        .map((c) => c.column_name)
        .sort();
    expect(names('users')).toEqual(
      ['created_at', 'id', 'last_login_at', 'password_hash', 'username'].sort(),
    );
    expect(names('sessions')).toEqual(
      ['created_at', 'expires_at', 'id', 'last_seen_at', 'token_hash', 'user_id'].sort(),
    );
  });

  it('gives no time column a default', async () => {
    const withDefault = await rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('users', 'sessions')
         AND data_type LIKE 'timestamp%' AND column_default IS NOT NULL`,
    );
    expect(withDefault).toEqual([]);
  });

  it('has the unique constraints, the foreign key with cascade and the index', async () => {
    const constraints = await rows<{ conname: string; contype: string; def: string }>(
      `SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid IN ('users'::regclass, 'sessions'::regclass)`,
    );
    const byName = new Map(constraints.map((c) => [c.conname, c]));
    expect(byName.get('users_username_unique')?.contype).toBe('u');
    expect(byName.get('sessions_token_hash_unique')?.contype).toBe('u');
    expect(byName.get('users_username_format')?.contype).toBe('c');
    expect(byName.get('users_password_hash_argon2id')?.contype).toBe('c');
    expect(byName.get('sessions_token_hash_format')?.contype).toBe('c');
    const fk = byName.get('sessions_user_id_users_id_fk');
    expect(fk?.contype).toBe('f');
    expect(fk?.def).toContain('REFERENCES users(id)');
    expect(fk?.def).toContain('ON DELETE CASCADE');
    const indexes = await rows<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'sessions_user_id_idx'`,
    );
    expect(indexes[0]?.indexdef).toContain('(user_id)');
  });

  async function addUser(username: string, passwordHash = hash): Promise<string> {
    const result = await testDb.database.db.execute<{ id: string }>(
      sql`INSERT INTO users (username, password_hash, created_at)
          VALUES (${username}, ${passwordHash}, now()) RETURNING id`,
    );
    return result.rows[0]?.id ?? '';
  }

  it('refuses a username outside the stored form and a hash that is not Argon2id', async () => {
    await expect(addUser('Upper')).rejects.toThrow();
    await expect(addUser('ab')).rejects.toThrow();
    await expect(addUser('a'.repeat(65))).rejects.toThrow();
    await expect(addUser('with space')).rejects.toThrow();
    await expect(addUser('plainhash', 'plain')).rejects.toThrow();
    await expect(addUser('bcrypt-user', '$2b$10$abcdefghijklmnopqrstuu')).rejects.toThrow();
  });

  it('refuses a session token hash that is not 64 lower-case hex characters', async () => {
    const userId = await addUser('tokenformat');
    const insert = (token: string) =>
      testDb.database.db.execute(
        sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
            VALUES (${token}, ${userId}, now(), now(), now())`,
      );
    await expect(insert('short')).rejects.toThrow();
    await expect(insert('A'.repeat(64))).rejects.toThrow();
  });

  it('deletes the sessions of a deleted user and keeps the others', async () => {
    const gone = await addUser('cascade-gone');
    const kept = await addUser('cascade-kept');
    const { db } = testDb.database;
    for (const [user, token] of [
      [gone, 'b'.repeat(64)],
      [gone, 'c'.repeat(64)],
      [kept, tokenHash],
    ] as const) {
      await db.execute(
        sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
            VALUES (${token}, ${user}, now(), now(), now())`,
      );
    }
    await db.execute(sql`DELETE FROM users WHERE id = ${gone}`);
    const left = await rows<{ user_id: string }>(`SELECT user_id FROM sessions`);
    expect(left.map((row) => row.user_id)).toEqual([kept]);
  });

  it('refuses a second token hash and a second username', async () => {
    const { db } = testDb.database;
    await addUser('unique-name');
    await expect(addUser('unique-name')).rejects.toThrow();
    const userId = await addUser('unique-token');
    const insert = () =>
      db.execute(
        sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
            VALUES (${'d'.repeat(64)}, ${userId}, now(), now(), now())`,
      );
    await insert();
    await expect(insert()).rejects.toThrow();
  });
});
