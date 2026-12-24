import pg from 'pg';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger, setLogger } from '../operations/index.js';
import { runImportCommand, type ImportDeps, type ImportIo } from './index.js';
import { describeFailure } from './run.js';
import { SourceError, type SchemaProblem, type YourlsSource } from './source.js';

vi.mock('../accounts/index.js', () => ({
  findUserByUsername: () => Promise.resolve({ id: 'u1', username: 'alice' }),
  OPERATOR: { id: 'operator', username: 'operator' },
}));

beforeAll(() => {
  setLogger(createLogger('error', { write: () => undefined }));
});

function setup(env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: ImportIo = {
    stdout: { write: (text) => out.push(text) },
    stderr: { write: (text) => err.push(text) },
    env,
  };
  return { io, out, err };
}

describe('runImportCommand without a database', () => {
  it('prints the usage on stdout for --help and exits 0 without preparing', async () => {
    const s = setup();
    const prepare = vi.fn(() => Promise.resolve(null));
    expect(await runImportCommand(['--help'], s.io, prepare)).toBe(0);
    expect(s.out.join('')).toContain('Usage: shortforge import-yourls');
    expect(s.err).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('exits 2 for a usage error before it prepares or connects, naming the argument', async () => {
    const s = setup();
    const prepare = vi.fn(() => Promise.resolve(null));
    expect(await runImportCommand(['--owner', 'alice'], s.io, prepare)).toBe(2);
    expect(prepare).not.toHaveBeenCalled();
    expect(s.out).toEqual([]);
    expect(s.err.join('')).toContain(
      'Give the YOURLS database with --mysql-url or YOURLS_MYSQL_URL.',
    );
    expect(s.err.join('')).toContain('Usage: shortforge import-yourls');
  });

  it('exits 2 and prints no part of a URL that holds a password', async () => {
    const s = setup({ YOURLS_MYSQL_PASSWORD: 'probe-env-password' });
    const prepare = vi.fn(() => Promise.resolve(null));
    const argv = [
      '--owner',
      'a',
      '--mysql-url',
      'mysql://probeuser:probe-url-password@probehost.test/probedb',
    ];
    expect(await runImportCommand(argv, s.io, prepare)).toBe(2);
    expect(prepare).not.toHaveBeenCalled();
    const text = s.out.join('') + s.err.join('');
    for (const secret of [
      'probeuser',
      'probe-url-password',
      'probehost',
      'probedb',
      'probe-env-password',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('exits 1 when the preparation fails, after the arguments were checked', async () => {
    const s = setup();
    const prepare = vi.fn(() => Promise.resolve(null));
    const argv = ['--owner', 'a', '--mysql-url', 'mysql://r@db.example.test/y'];
    expect(await runImportCommand(argv, s.io, prepare)).toBe(1);
    expect(prepare).toHaveBeenCalledOnce();
  });

  it('never throws: a failing preparation is exit 1 with a fixed message and no detail', async () => {
    const s = setup();
    const prepare = () =>
      Promise.reject(
        Object.assign(new Error('connect to probehost failed'), { code: 'ECONNREFUSED' }),
      );
    const argv = ['--owner', 'a', '--mysql-url', 'mysql://r@db.example.test/y'];
    expect(await runImportCommand(argv, s.io, prepare as () => Promise<ImportDeps | null>)).toBe(1);
    expect(s.err.join('')).toBe('The import stopped on an error (ECONNREFUSED).\n');
  });
});

describe('runImportCommand with a fake source', () => {
  const argv = ['--owner', 'alice', '--mysql-url', 'mysql://r@db.example.test/y'];
  const deps = (openSource: ImportDeps['openSource']) =>
    ({ db: {}, openSource }) as unknown as ImportDeps;
  const sourceWith = (problems: SchemaProblem[]): YourlsSource =>
    ({
      checkSchema: () => Promise.resolve(problems),
      close: () => Promise.resolve(),
    }) as unknown as YourlsSource;

  it.each([
    [
      { kind: 'shorturl-charset', table: 'yourls_log' } as const,
      'The shorturl column of yourls_log has a character set the importer cannot match exactly.\n',
    ],
    [
      { kind: 'keyword-length', table: 'yourls_url' } as const,
      'The keyword column of yourls_url is longer than 100 characters. Upgrade YOURLS to 1.8 or later before importing.\n',
    ],
  ])('exits 1 with a fixed message for the schema problem %j', async (problem, text) => {
    const s = setup();
    const code = await runImportCommand(argv, s.io, () =>
      Promise.resolve(deps(() => Promise.resolve(sourceWith([problem])))),
    );
    expect(code).toBe(1);
    expect(s.err.join('')).toBe(text);
  });

  it('tells to use ssl=verify when the driver refuses public key retrieval for a remote host', async () => {
    const s = setup();
    const code = await runImportCommand(argv, s.io, () =>
      Promise.resolve(
        deps(() => Promise.reject(new SourceError('PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED'))),
      ),
    );
    expect(code).toBe(1);
    expect(s.err.join('')).toContain('use ssl=verify');
    expect(s.err.join('')).not.toContain('db.example.test');
  });

  it('refuses ssl=required for a host that resolves to a public address, without naming it', async () => {
    const s = setup();
    const code = await runImportCommand(
      ['--owner', 'alice', '--mysql-url', 'mysql://r@yourls-db/y?ssl=required'],
      s.io,
      () => Promise.resolve(deps(() => Promise.reject(new SourceError('SSL_REQUIRED_PUBLIC')))),
    );
    expect(code).toBe(1);
    expect(s.err.join('')).toContain(
      "ssl=required does not check the server's certificate: use ssl=verify for a host that resolves to a public address.\n",
    );
    expect(s.err.join('')).not.toContain('yourls-db');
  });

  it('refuses a public host without ssl and names ssl=verify, without naming the host', async () => {
    const s = setup();
    const code = await runImportCommand(
      ['--owner', 'alice', '--mysql-url', 'mysql://r@db.example.test/y'],
      s.io,
      () => Promise.resolve(deps(() => Promise.reject(new SourceError('PLAINTEXT_PUBLIC')))),
    );
    expect(code).toBe(1);
    expect(s.err.join('')).toContain('use ssl=verify');
    expect(s.err.join('')).not.toContain('db.example.test');
  });
});

describe('describeFailure', () => {
  const pgError = (code: string): pg.DatabaseError =>
    Object.assign(new pg.DatabaseError('server error', 0, 'error'), { code });
  const withCode = (code: string): Error => Object.assign(new Error('detail'), { code });

  it('takes the SQLSTATE of a PostgreSQL error, also as the cause of a query error', () => {
    expect(describeFailure(pgError('23514'))).toEqual({ code: '23514', errorCode: 'database' });
    expect(describeFailure(new Error('Failed query', { cause: pgError('40P01') }))).toEqual({
      code: '40P01',
      errorCode: 'database',
    });
  });

  it('counts an unreachable database as database', () => {
    expect(describeFailure(withCode('ECONNREFUSED'))).toEqual({
      code: 'ECONNREFUSED',
      errorCode: 'database',
    });
  });

  it('does not take a Node code such as EPIPE for a SQLSTATE', () => {
    expect(describeFailure(withCode('EPIPE'))).toEqual({ code: 'EPIPE', errorCode: 'unexpected' });
    expect(describeFailure(withCode('ABCDE'))).toEqual({ code: 'ABCDE', errorCode: 'unexpected' });
  });

  it('answers the code of a SourceError, also in a cause', () => {
    const source = new SourceError('PROTOCOL_SEQUENCE_TIMEOUT');
    expect(describeFailure(source)).toEqual({
      code: 'PROTOCOL_SEQUENCE_TIMEOUT',
      errorCode: 'source',
    });
    expect(describeFailure(new Error('wrap', { cause: source })).errorCode).toBe('source');
  });

  it('names the error class when there is no code, and never a message', () => {
    expect(describeFailure(new TypeError('probe-detail'))).toEqual({
      code: 'TypeError',
      errorCode: 'unexpected',
    });
    expect(describeFailure('text')).toEqual({ code: 'unknown', errorCode: 'unexpected' });
  });
});

describe('runImportCommand and a signal during a source statement', () => {
  it('stops at once while the source is still answering, and closes the source', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const controller = new AbortController();
    const close = vi.fn(() => Promise.resolve());
    const source = {
      checkSchema: () => Promise.resolve([]),
      countLinks: () => Promise.resolve(10),
      // A statement that never answers.
      readLinks: () => {
        setTimeout(() => controller.abort(), 10);
        return new Promise<never>(() => undefined);
      },
      close,
    } as unknown as YourlsSource;
    const io: ImportIo = {
      stdout: { write: (text) => out.push(text) },
      stderr: { write: (text) => err.push(text) },
      env: {},
      signal: controller.signal,
    };
    const deps = {
      db: {},
      config: { clickRetentionDays: 180 },
      openSource: () => Promise.resolve(source),
    } as unknown as ImportDeps;
    const code = await runImportCommand(
      ['--owner', 'alice', '--mysql-url', 'mysql://r@db.example.test/y'],
      io,
      () => Promise.resolve(deps),
    );
    expect(code).toBe(1);
    expect(err.join('')).toContain('The import was stopped.');
    expect(out.join('')).toContain('Stopped early');
    expect(close).toHaveBeenCalledOnce();
  });
});
