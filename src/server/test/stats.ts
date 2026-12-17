import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { openCountryDb, type CountryLookup } from '../stats/index.js';
import type { Db } from '../operations/index.js';
import { writeCountryFixture } from './mmdb.js';

/** A country lookup over the fixture file; the file is removed once it is in memory. */
export function fixtureCountries(): CountryLookup {
  const dir = mkdtempSync(join(tmpdir(), 'sf-country-'));
  try {
    const file = join(dir, 'country.mmdb');
    writeCountryFixture(file);
    return openCountryDb(pathToFileURL(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Reads every text column of every table of the public schema and fails if a cell, or a captured
 * log line, holds one of the `values` (for example the test address and user agent).
 */
export async function expectNoTrace(
  db: Db,
  lines: readonly Record<string, unknown>[],
  values: readonly string[],
): Promise<void> {
  const columns = await db.execute<{ table_name: string; column_name: string }>(sql`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type IN ('text', 'character', 'character varying', 'jsonb', 'json')`);
  for (const { table_name: table, column_name: column } of columns.rows) {
    const cells = await db.execute<{ cell: string }>(
      sql`SELECT ${sql.identifier(column)}::text AS cell FROM ${sql.identifier(table)}
          WHERE ${sql.identifier(column)} IS NOT NULL`,
    );
    for (const { cell } of cells.rows) {
      for (const value of values) {
        expect(cell, `${table}.${column}`).not.toContain(value);
      }
    }
  }
  const log = JSON.stringify(lines);
  for (const value of values) expect(log).not.toContain(value);
}
