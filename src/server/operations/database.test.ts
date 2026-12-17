import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  connectWithRetry,
  createDatabase,
  DatabaseTimeoutError,
  getDb,
  isDatabaseUnavailable,
  isUniqueViolation,
  setDb,
  sqlStateOf,
} from './database.js';
import { StartupAborted, StartupError } from './errors.js';
import { captureLogger } from '../test/capture-logger.js';

function withCode(code: string, cause?: unknown): Error {
  return Object.assign(new Error('driver error'), { code }, cause === undefined ? {} : { cause });
}

describe('createDatabase', () => {
  it('limits the pool to 10 connections', async () => {
    const database = createDatabase('postgres://127.0.0.1:1/none');
    expect(database.pool.options.max).toBe(10);
    await database.close();
  });

  it('gives every connection a statement timeout of 5 seconds', async () => {
    const database = createDatabase('postgres://127.0.0.1:1/none');
    expect((database.pool.options as { statement_timeout?: number }).statement_timeout).toBe(5000);
    await database.close();
  });
});

describe('connectWithRetry', () => {
  it('returns at the first answer without sleeping', async () => {
    const { logger, lines } = captureLogger();
    const sleep = vi.fn(() => Promise.resolve());
    await connectWithRetry({ check: () => Promise.resolve() }, { log: logger, sleep });
    expect(sleep).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it('tries 10 times, 3 seconds apart, then names DATABASE_URL and never its value', async () => {
    const { logger, lines } = captureLogger();
    const sleeps: number[] = [];
    const check = vi.fn(() => Promise.reject(new Error('postgres://u:secret-probe@h/db')));
    const error = await connectWithRetry(
      { check },
      {
        log: logger,
        sleep: (ms) => {
          sleeps.push(ms);
          return Promise.resolve();
        },
      },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(StartupError);
    expect((error as Error).message).toBe(
      'Cannot connect to the database given by DATABASE_URL after 10 attempts.',
    );
    expect(check).toHaveBeenCalledTimes(10);
    expect(sleeps).toEqual(Array<number>(9).fill(3000));
    expect(lines.map((line) => line['msg'])).toEqual(
      Array.from({ length: 10 }, (_, i) => `database not reachable (attempt ${i + 1} of 10)`),
    );
    expect(JSON.stringify(lines)).not.toContain('secret-probe');
  });

  it('succeeds when a later attempt answers', async () => {
    const { logger } = captureLogger();
    let calls = 0;
    await connectWithRetry(
      { check: () => (++calls < 3 ? Promise.reject(new Error('down')) : Promise.resolve()) },
      { log: logger, sleep: () => Promise.resolve() },
    );
    expect(calls).toBe(3);
  });

  it('stops with StartupAborted when the signal aborts the wait, with no further attempt', async () => {
    const { logger } = captureLogger();
    const controller = new AbortController();
    const check = vi.fn(() => Promise.reject(new Error('down')));
    const promise = connectWithRetry({ check }, { log: logger, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(StartupAborted);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe('isDatabaseUnavailable', () => {
  it.each(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'])(
    'is true for %s',
    (code) => {
      expect(isDatabaseUnavailable(withCode(code))).toBe(true);
    },
  );

  it.each(['08000', '08006', '57P01', '57P02', '57P03'])('is true for SQLSTATE %s', (code) => {
    expect(isDatabaseUnavailable(withCode(code))).toBe(true);
  });

  it('is true one and two levels deep in cause, as drizzle wraps driver errors', () => {
    expect(
      isDatabaseUnavailable(new Error('Failed query', { cause: withCode('ECONNREFUSED') })),
    ).toBe(true);
    const twoDeep = new Error('outer', {
      cause: new Error('Failed query', { cause: withCode('57P01') }),
    });
    expect(isDatabaseUnavailable(twoDeep)).toBe(true);
  });

  it('is true for the connection timeout of pg and for the check timeout', () => {
    expect(isDatabaseUnavailable(new Error('timeout exceeded when trying to connect'))).toBe(true);
    expect(isDatabaseUnavailable(new DatabaseTimeoutError())).toBe(true);
  });

  it('is false for other errors and values', () => {
    expect(isDatabaseUnavailable(withCode('23505'))).toBe(false);
    expect(isDatabaseUnavailable(new Error('syntax'))).toBe(false);
    expect(isDatabaseUnavailable('ECONNREFUSED')).toBe(false);
    expect(isDatabaseUnavailable(undefined)).toBe(false);
  });

  it('stops at a cycle in cause', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(isDatabaseUnavailable(a)).toBe(false);
  });

  it('looks at most 10 levels deep', () => {
    let error: Error = withCode('ECONNREFUSED');
    for (let i = 0; i < 10; i++) error = new Error('wrap', { cause: error });
    expect(isDatabaseUnavailable(error)).toBe(false);
  });
});

describe('getDb', () => {
  it('throws before setDb and returns the database after it', async () => {
    vi.resetModules();
    const module = await import('./database.js');
    expect(() => module.getDb()).toThrow('before setDb');
    const database = module.createDatabase('postgres://127.0.0.1:1/none');
    module.setDb(database.db);
    expect(module.getDb()).toBe(database.db);
    await database.close();
    expect(typeof getDb).toBe('function');
    expect(typeof setDb).toBe('function');
  });
});

describe('pool errors', () => {
  it('logs an idle client error through the err serializer: class, code and stack, no message', async () => {
    const { captureLogger } = await import('../test/capture-logger.js');
    const { setLogger } = await import('./logger.js');
    const { createDatabase } = await import('./database.js');
    const { logger, lines } = captureLogger();
    setLogger(logger);
    const database = createDatabase('postgres://127.0.0.1:1/unused');
    const failure = Object.assign(new Error('terminating connection leak-probe'), {
      severity: 'FATAL',
      code: '57P01',
    });
    database.pool.emit('error', failure);
    await database.close();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      msg: 'database connection error',
      err: { type: 'Error', code: '57P01' },
    });
    expect(JSON.stringify(lines)).not.toContain('leak-probe');
  });
});

const violation = (constraint: string): Error =>
  Object.assign(new Error('duplicate key'), { code: '23505', constraint });

describe('isUniqueViolation', () => {
  it('finds the violation on the error itself', () => {
    expect(isUniqueViolation(violation('users_username_unique'), 'users_username_unique')).toBe(
      true,
    );
  });

  it('finds it one and two levels down the cause chain', () => {
    const one = new Error('query failed', { cause: violation('c') });
    const two = new Error('transaction failed', { cause: one });
    expect(isUniqueViolation(one, 'c')).toBe(true);
    expect(isUniqueViolation(two, 'c')).toBe(true);
  });

  it('refuses another constraint, another code and other values', () => {
    expect(isUniqueViolation(violation('other'), 'c')).toBe(false);
    expect(
      isUniqueViolation(Object.assign(new Error('x'), { code: '23503', constraint: 'c' }), 'c'),
    ).toBe(false);
    expect(isUniqueViolation(undefined, 'c')).toBe(false);
    expect(isUniqueViolation('23505', 'c')).toBe(false);
    expect(isUniqueViolation(new Error('plain'), 'c')).toBe(false);
  });

  it('stops on a cycle', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(isUniqueViolation(a, 'c')).toBe(false);
  });

  it('gives up beyond ten levels', () => {
    let error: Error = violation('c');
    for (let i = 0; i < 10; i++) error = new Error('wrap', { cause: error });
    expect(isUniqueViolation(error, 'c')).toBe(false);
  });
});

describe('sqlStateOf', () => {
  const serverError = (code: string): pg.DatabaseError =>
    Object.assign(new pg.DatabaseError('server error', 0, 'error'), { code });

  it('answers the code of a pg DatabaseError, also in a cause as drizzle wraps it', () => {
    expect(sqlStateOf(serverError('23514'))).toBe('23514');
    expect(sqlStateOf(new Error('Failed query', { cause: serverError('40P01') }))).toBe('40P01');
  });

  it('answers undefined for a Node or driver code on any other error', () => {
    expect(sqlStateOf(withCode('EPIPE'))).toBeUndefined();
    expect(sqlStateOf(withCode('23505'))).toBeUndefined();
    expect(sqlStateOf(new Error('wrap', { cause: withCode('ECONNRESET') }))).toBeUndefined();
    expect(sqlStateOf('23505')).toBeUndefined();
    expect(sqlStateOf(undefined)).toBeUndefined();
  });
});
