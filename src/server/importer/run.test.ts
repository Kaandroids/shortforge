import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger, setLogger } from '../operations/index.js';
import { runImportCommand, type ImportDeps, type ImportIo } from './index.js';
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
});
