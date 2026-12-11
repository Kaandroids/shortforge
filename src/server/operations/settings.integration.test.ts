import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger } from '../test/capture-logger.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { StartupError } from './errors.js';
import { runMigrations } from './migrations.js';
import {
  deleteSetting,
  getSetting,
  setSetting,
  SettingKeyError,
  SettingValueError,
  validateAllSettings,
  type SettingKey,
} from './settings.js';

const hash = 'a'.repeat(64);

describe.skipIf(skipWithoutDatabase)('settings against PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeEach(async () => {
    testDb = await createTestDatabase();
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });

  afterEach(async () => {
    await testDb.drop();
  });

  it('gives the default, then the stored value, and undefined for a key without a default', async () => {
    const { db } = testDb.database;
    expect(await getSetting(db, 'site_name')).toBe('Shortforge');
    expect(await getSetting(db, 'setup_token_hash')).toBeUndefined();
    await setSetting(db, 'site_name', 'My links');
    expect(await getSetting(db, 'site_name')).toBe('My links');
  });

  it('writes the same value twice and updates it', async () => {
    const { db } = testDb.database;
    await setSetting(db, 'setup_token_hash', hash);
    await setSetting(db, 'setup_token_hash', hash);
    await setSetting(db, 'setup_token_hash', 'b'.repeat(64));
    expect(await getSetting(db, 'setup_token_hash')).toBe('b'.repeat(64));
  });

  it('leaves one row after 20 concurrent writes', async () => {
    const { db } = testDb.database;
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => setSetting(db, 'site_name', `name ${i}`)),
    );
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM settings WHERE key = 'site_name'`,
    );
    expect((rows.rows[0] as { n: number }).n).toBe(1);
  });

  it('removes a row and reports whether there was one', async () => {
    const { db } = testDb.database;
    await setSetting(db, 'site_name', 'x');
    expect(await deleteSetting(db, 'site_name')).toBe(true);
    expect(await deleteSetting(db, 'site_name')).toBe(false);
  });

  it('refuses a blank or unknown key on every function', async () => {
    const { db } = testDb.database;
    for (const key of ['', '   ', 'nope'] as unknown as SettingKey[]) {
      await expect(getSetting(db, key)).rejects.toBeInstanceOf(SettingKeyError);
      await expect(setSetting(db, key, 'x')).rejects.toBeInstanceOf(SettingKeyError);
      await expect(deleteSetting(db, key)).rejects.toBeInstanceOf(SettingKeyError);
    }
  });

  it('validates the value on write', async () => {
    const { db } = testDb.database;
    await expect(setSetting(db, 'site_name', '')).rejects.toBeInstanceOf(SettingValueError);
    await expect(setSetting(db, 'site_name', 'x'.repeat(65))).rejects.toBeInstanceOf(
      SettingValueError,
    );
    await expect(setSetting(db, 'setup_token_hash', 'XYZ')).rejects.toBeInstanceOf(
      SettingValueError,
    );
    await expect(setSetting(db, 'site_name', 5 as never)).rejects.toBeInstanceOf(SettingValueError);
  });

  it('validates the value on read', async () => {
    const { db } = testDb.database;
    await db.execute(sql`INSERT INTO settings (key, value) VALUES ('site_name', '42'::jsonb)`);
    await expect(getSetting(db, 'site_name')).rejects.toThrow(
      'Setting "site_name" has an invalid value.',
    );
  });

  it('refuses a blank key in the table itself', async () => {
    const { db } = testDb.database;
    await expect(
      db.execute(sql`INSERT INTO settings (key, value) VALUES ('  ', '1'::jsonb)`),
    ).rejects.toThrow();
  });

  describe('validateAllSettings', () => {
    it('accepts an empty table and valid rows', async () => {
      const { db } = testDb.database;
      await validateAllSettings(db);
      await setSetting(db, 'site_name', 'ok');
      await validateAllSettings(db);
    });

    it('stops naming an unknown key, without a value', async () => {
      const { db } = testDb.database;
      await db.execute(
        sql`INSERT INTO settings (key, value) VALUES ('mystery', '"value-probe"'::jsonb)`,
      );
      const error = await validateAllSettings(db).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(StartupError);
      expect((error as Error).message).toBe('Setting "mystery" is not known to this version.');
    });

    it('stops naming a key with an invalid value, without the value', async () => {
      const { db } = testDb.database;
      await db.execute(sql`INSERT INTO settings (key, value) VALUES ('site_name', '"  "'::jsonb)`);
      const error = await validateAllSettings(db).catch((err: unknown) => err);
      expect((error as Error).message).toBe('Setting "site_name" has an invalid value.');
    });

    it('stops as a database problem when the table cannot be read', async () => {
      const { db } = testDb.database;
      await db.execute(sql`DROP TABLE settings`);
      const error = await validateAllSettings(db).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(StartupError);
      expect((error as Error).message).toBe('The settings table cannot be read.');
    });
  });
});
