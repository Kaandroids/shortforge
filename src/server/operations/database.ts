import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { t } from '../../shared/strings.js';
import { StartupAborted, StartupError } from './errors.js';
import { getLogger, type Logger } from './logger.js';

/** Resolves when the database answers `SELECT 1`, rejects otherwise. */
export type DatabaseCheck = (timeoutMs?: number) => Promise<void>;

export type Db = NodePgDatabase;

/** The transaction object that `db.transaction` hands to its callback. */
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface Database {
  pool: pg.Pool;
  db: Db;
  check: DatabaseCheck;
  close: () => Promise<void>;
}

/** Rejected by `check` when the database does not answer in time. */
export class DatabaseTimeoutError extends Error {
  constructor() {
    super('database check timed out');
    this.name = 'DatabaseTimeoutError';
  }
}

const poolSize = 10;
/**
 * Every connection ends a statement after this long (ADR 0028), so a query that hangs gives its
 * connection back. The migration runner lifts it inside its own transaction.
 */
const statementTimeoutMs = 5000;

export function createDatabase(url: string): Database {
  const pool = new pg.Pool({
    connectionString: url,
    max: poolSize,
    connectionTimeoutMillis: 2000,
    statement_timeout: statementTimeoutMs,
  });
  // An idle client error must not crash the process; it is logged through the `err` serializer,
  // which keeps its class, code and stack and never its message.
  pool.on('error', (err: Error) => {
    try {
      getLogger().warn({ err }, t('database.connectionError'));
    } catch {
      // No logger yet: nothing to report to.
    }
  });
  return {
    pool,
    db: drizzle(pool),
    check: async (timeoutMs = 2000) => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DatabaseTimeoutError()), timeoutMs);
      });
      try {
        // `query_timeout` also releases the pool client when the database stops answering.
        await Promise.race([
          pool.query({ text: 'SELECT 1', query_timeout: timeoutMs } as pg.QueryConfig),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => pool.end(),
  };
}

function errorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}

const unavailableNodeCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
const unavailableSqlStates = new Set(['57P01', '57P02', '57P03']);
const maxCauseDepth = 10;

/** True when the error, or one of its causes, says that the database cannot be reached. */
export function isDatabaseUnavailable(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return false;
    seen.add(current);
    const code = errorCode(current);
    if (code !== undefined) {
      if (unavailableNodeCodes.has(code) || unavailableSqlStates.has(code)) return true;
      if (code.startsWith('08') && code.length === 5) return true;
    }
    if (current instanceof DatabaseTimeoutError) return true;
    if (current instanceof Error && current.message === 'timeout exceeded when trying to connect') {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

export interface ConnectOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  log?: Logger;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new StartupAborted());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new StartupAborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Waits until the database answers, trying `attempts` times, `delayMs` apart. The error names
 * `DATABASE_URL` and never its value. An aborted `signal` ends the loop with `StartupAborted`.
 */
export async function connectWithRetry(
  database: Pick<Database, 'check'>,
  options: ConnectOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? 10;
  const delayMs = options.delayMs ?? 3000;
  const sleep = options.sleep ?? abortableSleep;
  const log = options.log ?? getLogger();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (options.signal?.aborted) throw new StartupAborted();
    try {
      await database.check();
      return;
    } catch {
      log.warn(t('database.notReachable', { attempt, attempts }));
    }
    if (attempt < attempts) await sleep(delayMs, options.signal);
  }
  throw new StartupError(t('database.cannotConnect', { attempts }));
}

let current: Db | undefined;

export function setDb(db: Db): void {
  current = db;
}

/** The database set by the startup step. Throws when called before `setDb`. */
export function getDb(): Db {
  if (current === undefined) throw new Error('getDb was called before setDb');
  return current;
}

/**
 * The SQLSTATE of the first PostgreSQL error (pg's `DatabaseError`) in the error or its causes, or
 * undefined. Only a server error counts: a Node code such as `EPIPE` on another error is no SQLSTATE.
 */
export function sqlStateOf(err: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return undefined;
    seen.add(current);
    if (current instanceof pg.DatabaseError && typeof current.code === 'string') {
      return current.code;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

/**
 * True when the error, or one of its causes, is a PostgreSQL query that ran over its time (the
 * statement timeout, 57014). Drizzle wraps the driver error,
 * so the cause chain is walked.
 */
export function isStatementTimeout(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return false;
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (code === '57014') return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/**
 * True when the error, or one of its causes, is a PostgreSQL unique violation (23505) of the
 * named constraint. Drizzle wraps the driver error, so the cause chain is walked.
 */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let depth = 0; depth < maxCauseDepth; depth++) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return false;
    seen.add(current);
    const fields = current as { code?: unknown; constraint?: unknown };
    if (fields.code === '23505' && fields.constraint === constraint) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}
