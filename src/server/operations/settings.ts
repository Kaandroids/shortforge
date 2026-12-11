import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { t } from '../../shared/strings.js';
import type { Db } from './database.js';
import { StartupError } from './errors.js';
import { settings } from './schema.js';

// The registry of settings: the only keys that may be stored, and the shape of each value. It is
// applied on every read and every write, so the table cannot hold a value the code cannot read.
const settingSchemas = {
  site_name: z.string().trim().min(1).max(64),
  setup_token_hash: z.string().regex(/^[0-9a-f]{64}$/),
} as const;

const settingDefaults: { [K in SettingKey]?: SettingValue<K> } = { site_name: 'Shortforge' };

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingSchemas)[K]>;

/** Thrown for a blank key or a key that is not in the registry. */
export class SettingKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingKeyError';
  }
}

/** Thrown for a value that does not fit its key's schema. The message never holds the value. */
export class SettingValueError extends Error {
  constructor(readonly key: string) {
    super(t('settings.invalidValue', { key }));
    this.name = 'SettingValueError';
  }
}

function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(settingSchemas, key);
}

function checkKey(key: string): SettingKey {
  if (key.trim() === '') throw new SettingKeyError(t('settings.blankKey'));
  if (!isSettingKey(key)) throw new SettingKeyError(t('settings.unknownKey', { key }));
  return key;
}

function parseValue<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
  const result = settingSchemas[key].safeParse(value);
  if (!result.success) throw new SettingValueError(key);
  return result.data;
}

/** The stored value, else the default, else undefined. */
export async function getSetting<K extends SettingKey>(
  db: Db,
  key: K,
): Promise<SettingValue<K> | undefined> {
  checkKey(key);
  const rows = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key));
  const row = rows[0];
  if (row === undefined) return settingDefaults[key];
  return parseValue(key, row.value);
}

/** Writes the value in one upsert: the same value twice succeeds, concurrent writes leave one row. */
export async function setSetting<K extends SettingKey>(
  db: Db,
  key: K,
  value: SettingValue<K>,
): Promise<void> {
  checkKey(key);
  const checked = parseValue(key, value);
  await db
    .insert(settings)
    .values({ key, value: checked })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: checked, updatedAt: sql`now()` },
    });
}

/** Removes the row; true when there was one. */
export async function deleteSetting(db: Db, key: SettingKey): Promise<boolean> {
  checkKey(key);
  const rows = await db
    .delete(settings)
    .where(eq(settings.key, key))
    .returning({ key: settings.key });
  return rows.length > 0;
}

/** Startup step: every stored row must have a known key and a valid value. */
export async function validateAllSettings(db: Db): Promise<void> {
  let rows: { key: string; value: unknown }[];
  try {
    rows = await db.select({ key: settings.key, value: settings.value }).from(settings);
  } catch (err) {
    throw new StartupError(t('settings.cannotRead'), { cause: err });
  }
  for (const row of rows) {
    if (!isSettingKey(row.key)) {
      throw new StartupError(t('settings.unknownKey', { key: row.key }));
    }
    if (!settingSchemas[row.key].safeParse(row.value).success) {
      throw new StartupError(t('settings.invalidValue', { key: row.key }));
    }
  }
}
