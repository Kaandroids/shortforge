import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { createUser, findUserByUsername, hasUsers, OPERATOR, resetPassword } from './index.js';
import { argon2Passwords } from './passwords.js';

// Distinctive values: none of them may appear in any log line.
const probePassword = 'probe-password-7f3a91c2';
const probeNewPassword = 'probe-new-password-b84d10e5';

async function failure(work: Promise<unknown>): Promise<ProblemError> {
  const err = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ProblemError);
  return err as ProblemError;
}

describe.skipIf(skipWithoutDatabase)('user functions against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let log: ReturnType<typeof captureLogger>;
  const passwords = fakePasswords();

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
    await db.execute(sql`DELETE FROM users`);
  });
  afterEach(() => {
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain(probePassword);
    expect(text).not.toContain(probeNewPassword);
    expect(text).not.toContain('$argon2id$');
  });

  const make = (username: string, password = probePassword) =>
    createUser(db, { username, password }, { actor: null }, passwords);

  async function addSession(userId: string, token: string): Promise<void> {
    await db.execute(
      sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
          VALUES (${token}, ${userId}, now(), now(), now() + interval '1 day')`,
    );
  }
  const sessionCount = async (userId: string): Promise<number> =>
    (
      await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${userId}`,
      )
    ).rows[0]?.n ?? -1;

  describe('createUser', () => {
    it('stores the username in lower case and returns only id and username', async () => {
      const user = await make('Alice.Smith');
      expect(user).toEqual({ id: user.id, username: 'alice.smith' });
      expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(Object.keys(user).sort()).toEqual(['id', 'username']);
      const row = await db.execute<{ username: string; created_at: string }>(
        sql`SELECT username, created_at FROM users WHERE id = ${user.id}`,
      );
      expect(row.rows[0]?.username).toBe('alice.smith');
      expect(row.rows[0]?.created_at).toBeTruthy();
    });

    it('answers a taken username, in any case, with a conflict on the field', async () => {
      await make('alice');
      for (const again of ['alice', 'ALICE', 'Alice']) {
        const err = await failure(make(again));
        expect(err.status).toBe(409);
        expect(err.errors).toEqual([
          { field: 'username', message: 'This username is already taken' },
        ]);
      }
      expect(
        (await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM users`)).rows[0]?.n,
      ).toBe(1);
    });

    it('creates one user when the same name is created twice at once', async () => {
      const results = await Promise.allSettled([make('racer'), make('RACER')]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected');
      expect((rejected as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    });

    it.each([
      ['too short', 'ab'],
      ['too long', 'a'.repeat(65)],
      ['a disallowed character', 'alice smith'],
      ['a non-ASCII letter', 'älice'],
      ['empty', ''],
    ])('refuses a username that is %s, naming the field', async (_name, username) => {
      const err = await failure(make(username));
      expect(err.status).toBe(400);
      expect(err.errors?.map((e) => e.field)).toEqual(['username']);
      expect(await hasUsers(db)).toBe(false);
    });

    it.each([
      ['11 characters', 'a'.repeat(11)],
      ['129 characters', 'a'.repeat(129)],
      ['empty', ''],
    ])('refuses a password of %s, naming the field', async (_name, password) => {
      const err = await failure(make('alice', password));
      expect(err.status).toBe(400);
      expect(err.errors).toEqual([{ field: 'password', message: 'Use 12 to 128 characters' }]);
      expect(await hasUsers(db)).toBe(false);
    });

    it('accepts the limits of both rules', async () => {
      await make('abc', 'a'.repeat(12));
      await make('b'.repeat(64), 'a'.repeat(128));
      expect(await hasUsers(db)).toBe(true);
    });

    it('names both fields when both are wrong and never echoes the input', async () => {
      const err = await failure(make('x y', 'short'));
      expect(err.errors?.map((e) => e.field)).toEqual(['username', 'password']);
      expect(JSON.stringify(err.errors)).not.toContain('short');
    });

    it('stores the hash of the NFC password and never the password', async () => {
      const user = await make('nfc-user', 'é'.repeat(12));
      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE id = ${user.id}`,
      );
      expect(row.rows[0]?.password_hash).toBe(`$argon2id$fake$${'é'.repeat(12)}`);
    });

    it('writes user.created with the actor and the target, and no password or hash', async () => {
      const actor = { id: 'actor-id', username: 'admin' };
      const user = await createUser(
        db,
        { username: 'Bob.Jones', password: probePassword },
        { actor, requestId: 'req-1' },
        passwords,
      );
      const line = log.lines.find((l) => l['event'] === 'user.created');
      expect(line).toMatchObject({
        level: 30,
        actorId: 'actor-id',
        actorUsername: 'admin',
        requestId: 'req-1',
        targetUserId: user.id,
        targetUsername: 'bob.jones',
      });
    });

    it('writes user.created without an actor during setup, and nothing for a refusal', async () => {
      await make('setup-user');
      const line = log.lines.find((l) => l['event'] === 'user.created');
      expect(line).toBeDefined();
      expect(line).not.toHaveProperty('actorId');
      log.lines.length = 0;
      await failure(make('setup-user'));
      await failure(make('ab'));
      expect(log.lines.filter((l) => l['event'] === 'user.created')).toEqual([]);
    });

    it('hashes with the real Argon2id parameters by default', async () => {
      const user = await createUser(
        db,
        { username: 'real-hash', password: probePassword },
        { actor: null },
      );
      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE id = ${user.id}`,
      );
      const stored = row.rows[0]?.password_hash ?? '';
      expect(stored.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
      expect(await argon2Passwords.verify(stored, probePassword)).toBe(true);
      expect(stored).not.toContain(probePassword);
    });
  });

  describe('hasUsers', () => {
    it('is false on an empty table and true after createUser', async () => {
      expect(await hasUsers(db)).toBe(false);
      await make('first-user');
      expect(await hasUsers(db)).toBe(true);
    });
  });

  describe('findUserByUsername', () => {
    it('finds the user stored as alice by ALICE, with only id and username', async () => {
      const created = await make('alice');
      const found = await findUserByUsername(db, 'ALICE');
      expect(found).toEqual({ id: created.id, username: 'alice' });
      expect(Object.keys(found ?? {}).sort()).toEqual(['id', 'username']);
      expect(JSON.stringify(found)).not.toContain('argon2');
    });

    it('does not find a user through a name that only lower-cases into theirs', async () => {
      await make('kaan');
      // U+212A KELVIN SIGN lower-cases to ASCII k, but is not a valid username character.
      expect(await findUserByUsername(db, '\u212Aaan')).toBeUndefined();
      expect(await findUserByUsername(db, 'KAAN')).toMatchObject({ username: 'kaan' });
    });

    it('returns nothing for an unknown name, an invalid name or an empty one', async () => {
      await make('alice');
      expect(await findUserByUsername(db, 'bob')).toBeUndefined();
      expect(await findUserByUsername(db, "al'; DROP TABLE users;--")).toBeUndefined();
      expect(await findUserByUsername(db, '')).toBeUndefined();
    });
  });

  describe('resetPassword', () => {
    it('replaces the hash and deletes every session of that user only', async () => {
      const target = await createTestUser(db, {
        username: 'target',
        password: probePassword,
        passwords,
      });
      const other = await createTestUser(db, { username: 'other', passwords });
      await addSession(target.id, 'a'.repeat(64));
      await addSession(target.id, 'b'.repeat(64));
      await addSession(other.id, 'c'.repeat(64));
      log.lines.length = 0;

      await resetPassword(db, 'TARGET', probeNewPassword, passwords);

      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE id = ${target.id}`,
      );
      expect(row.rows[0]?.password_hash).toBe(`$argon2id$fake$${probeNewPassword}`);
      expect(await sessionCount(target.id)).toBe(0);
      expect(await sessionCount(other.id)).toBe(1);
    });

    it('logs user.password_reset with the actor operator and no password', async () => {
      const target = await make('target');
      log.lines.length = 0;
      await resetPassword(db, 'target', probeNewPassword, passwords);
      const line = log.lines.find((l) => l['event'] === 'user.password_reset');
      expect(line).toMatchObject({
        actorId: OPERATOR.id,
        actorUsername: 'operator',
        targetUserId: target.id,
        targetUsername: 'target',
        apiKeysRevoked: 0,
      });
      expect(OPERATOR).toEqual({ id: 'operator', username: 'operator' });
    });

    it('applies the password rule and changes nothing when it fails', async () => {
      const target = await make('target');
      await addSession(target.id, 'a'.repeat(64));
      const err = await failure(resetPassword(db, 'target', 'a'.repeat(11), passwords));
      expect(err.status).toBe(400);
      expect(err.errors?.map((e) => e.field)).toEqual(['password']);
      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE id = ${target.id}`,
      );
      expect(row.rows[0]?.password_hash).toBe(`$argon2id$fake$${probePassword}`);
      expect(await sessionCount(target.id)).toBe(1);
      expect(log.lines.filter((l) => l['event'] === 'user.password_reset')).toEqual([]);
    });

    it('answers a clear not-found error for an unknown username and logs nothing', async () => {
      await make('someone');
      const err = await failure(resetPassword(db, 'nobody', probeNewPassword, passwords));
      expect(err.status).toBe(404);
      expect(err.detail).toBe('No user has this username');
      expect(log.lines.filter((l) => l['event'] === 'user.password_reset')).toEqual([]);
    });

    it('does not reset a user through a name that only lower-cases into theirs', async () => {
      await make('kaan');
      const err = await failure(resetPassword(db, '\u212Aaan', probeNewPassword, passwords));
      expect(err.status).toBe(404);
    });

    it('works with the real Argon2id hashing', async () => {
      await createUser(db, { username: 'real', password: probePassword }, { actor: null });
      await resetPassword(db, 'real', probeNewPassword);
      const row = await db.execute<{ password_hash: string }>(
        sql`SELECT password_hash FROM users WHERE username = 'real'`,
      );
      const stored = row.rows[0]?.password_hash ?? '';
      expect(await argon2Passwords.verify(stored, probeNewPassword)).toBe(true);
      expect(await argon2Passwords.verify(stored, probePassword)).toBe(false);
    });
  });

  describe('sessions of a deleted user', () => {
    it('are deleted with the user', async () => {
      const user = await make('doomed');
      await addSession(user.id, 'a'.repeat(64));
      await db.execute(sql`DELETE FROM users WHERE id = ${user.id}`);
      expect(await sessionCount(user.id)).toBe(0);
    });
  });
});
