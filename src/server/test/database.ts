import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type Database } from '../operations/index.js';

const databaseUrl = process.env['DATABASE_URL'];
const inCi = process.env['CI'] === 'true';

/** Integration tests skip only locally without `DATABASE_URL`; in CI a missing URL fails. */
export const skipWithoutDatabase = !databaseUrl && !inCi;

if (skipWithoutDatabase) {
  console.warn('SKIPPED integration tests: DATABASE_URL is not set (it is required in CI).');
}

export interface TestDatabase {
  /** The connection string of the new database. */
  url: string;
  database: Database;
  /** Closes every pool of the test and drops the database. */
  drop(): Promise<void>;
}

function withDatabaseName(url: string, name: string): string {
  const changed = new URL(url);
  changed.pathname = `/${name}`;
  return changed.toString();
}

/** Creates an empty database named `sf_test_<random>` next to the one in `DATABASE_URL`. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!databaseUrl) throw new Error('DATABASE_URL must be set to run the integration tests');
  const name = `sf_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = withDatabaseName(databaseUrl, name);
  const database = createDatabase(url);
  return {
    url,
    database,
    drop: async () => {
      await database.close().catch(() => undefined);
      const dropper = new pg.Client({ connectionString: databaseUrl });
      await dropper.connect();
      try {
        await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await dropper.end();
      }
    },
  };
}
