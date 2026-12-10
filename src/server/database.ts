import pg from 'pg';

/** Resolves when the database answers `SELECT 1`, rejects otherwise. */
export type DatabaseCheck = () => Promise<void>;

export interface Database {
  check: DatabaseCheck;
  close: () => Promise<void>;
}

export function createDatabase(connectionString: string | undefined): Database {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 2000,
  });
  // An idle client error must not crash the process; the next check reports it.
  pool.on('error', () => undefined);
  return {
    check: async () => {
      await pool.query('SELECT 1');
    },
    close: () => pool.end(),
  };
}
