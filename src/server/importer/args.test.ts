import { describe, expect, it } from 'vitest';
import { parseImportArgs, type ImportArgs } from './args.js';

const url = 'mysql://reader@db.example.test:3307/yourls';

function run(argv: string[], env: Record<string, string | undefined> = {}): ImportArgs {
  const result = parseImportArgs(argv, env);
  if (result.kind !== 'run') throw new Error(JSON.stringify(result));
  return result.args;
}

function usageError(argv: string[], env: Record<string, string | undefined> = {}): string {
  const result = parseImportArgs(argv, env);
  if (result.kind !== 'usage-error') throw new Error(`expected a usage error: ${result.kind}`);
  return result.message;
}

describe('parseImportArgs', () => {
  it('gives every default', () => {
    expect(run(['--mysql-url', url, '--owner', 'alice'])).toEqual({
      source: { user: 'reader', host: 'db.example.test', port: 3307, database: 'yourls' },
      password: undefined,
      prefix: 'yourls_',
      owner: 'alice',
      dryRun: false,
      onConflict: 'skip',
      batchSize: 100,
    });
  });

  it('reads every flag, as the next argument and after =', () => {
    const expected = {
      prefix: 'sho_',
      owner: 'alice',
      dryRun: true,
      onConflict: 'rename',
      batchSize: 7,
    };
    expect(
      run([
        '--mysql-url',
        url,
        '--prefix',
        'sho_',
        '--owner',
        'alice',
        '--dry-run',
        '--on-conflict',
        'rename',
        '--batch-size',
        '7',
      ]),
    ).toMatchObject(expected);
    expect(
      run([
        `--mysql-url=${url}`,
        '--prefix=sho_',
        '--owner=alice',
        '--dry-run',
        '--on-conflict=rename',
        '--batch-size=7',
      ]),
    ).toMatchObject(expected);
  });

  it('takes the URL from YOURLS_MYSQL_URL, and the flag wins when both are set', () => {
    const env = { YOURLS_MYSQL_URL: 'mysql://other@elsewhere.example.test/other' };
    expect(run(['--owner', 'alice'], env).source.database).toBe('other');
    expect(run(['--owner', 'alice', '--mysql-url', url], env).source.database).toBe('yourls');
  });

  it('takes the password from YOURLS_MYSQL_PASSWORD only, and an empty one is none', () => {
    expect(
      run(['--owner', 'a', '--mysql-url', url], { YOURLS_MYSQL_PASSWORD: 'pw' }).password,
    ).toBe('pw');
    expect(
      run(['--owner', 'a', '--mysql-url', url], { YOURLS_MYSQL_PASSWORD: '' }).password,
    ).toBeUndefined();
  });

  it('accepts an empty prefix in both forms and the longest prefix', () => {
    expect(run(['--owner', 'a', '--mysql-url', url, '--prefix', '']).prefix).toBe('');
    expect(run(['--owner', 'a', '--mysql-url', url, '--prefix=']).prefix).toBe('');
    expect(
      run(['--owner', 'a', '--mysql-url', url, `--prefix=${'a'.repeat(64)}`]).prefix,
    ).toHaveLength(64);
  });

  it.each(['1', '100', '1000'])('accepts --batch-size %s', (value) => {
    expect(run(['--owner', 'a', '--mysql-url', url, '--batch-size', value]).batchSize).toBe(
      Number(value),
    );
  });

  it('answers help for --help and -h, even beside other arguments', () => {
    expect(parseImportArgs(['--help'], {}).kind).toBe('help');
    expect(parseImportArgs(['-h'], {}).kind).toBe('help');
    expect(parseImportArgs(['--owner', 'a', '--help'], {}).kind).toBe('help');
  });

  it('carries the warning of ssl=required for a local host', () => {
    const result = parseImportArgs(
      ['--owner', 'a', '--mysql-url', 'mysql://r@yourls-db/y?ssl=required'],
      {},
    );
    expect(result.kind === 'run' && result.warnings).toHaveLength(1);
  });

  it.each([
    [['--owner', 'a'], {}, 'Give the YOURLS database with --mysql-url or YOURLS_MYSQL_URL.'],
    [
      ['--owner', 'a'],
      { YOURLS_MYSQL_URL: '' },
      'Give the YOURLS database with --mysql-url or YOURLS_MYSQL_URL.',
    ],
    [['--mysql-url', url], {}, '--owner is required.'],
    [['--mysql-url', url, '--owner', ''], {}, '--owner is required.'],
    [['--mysql-url', url, '--owner'], {}, '--owner is required.'],
    [
      ['--mysql-url', 'mysql://r:pw@h.example.test/d', '--owner', 'a'],
      {},
      'Do not put the password in the URL: set YOURLS_MYSQL_PASSWORD instead.',
    ],
    [
      ['--owner', 'a'],
      { YOURLS_MYSQL_URL: 'mysql://r:pw@h.example.test/d' },
      'Do not put the password in the URL: set YOURLS_MYSQL_PASSWORD instead.',
    ],
    [
      ['--mysql-url', 'ftp://r@h.example.test/d', '--owner', 'a'],
      {},
      'The YOURLS database URL is not valid: use mysql://user@host:port/database.',
    ],
    [
      ['--mysql-url', '--owner', 'a'],
      {},
      'The YOURLS database URL is not valid: use mysql://user@host:port/database.',
    ],
    [
      ['--mysql-url', url, '--owner', 'a', '--prefix', 'a-b'],
      {},
      '--prefix may hold only letters, digits and _, at most 64 characters.',
    ],
    [
      ['--mysql-url', url, '--owner', 'a', '--prefix', 'a'.repeat(65)],
      {},
      '--prefix may hold only letters, digits and _, at most 64 characters.',
    ],
    [
      ['--mysql-url', url, '--owner', 'a', '--prefix'],
      {},
      '--prefix may hold only letters, digits and _, at most 64 characters.',
    ],
    ...['0', '1001', '1e2', ' 5', '-1', '1.5', 'abc', '', '00000', '٣'].map(
      (value) =>
        [
          ['--mysql-url', url, '--owner', 'a', `--batch-size=${value}`],
          {},
          '--batch-size must be a whole number from 1 to 1,000.',
        ] as const,
    ),
    [
      ['--mysql-url', url, '--owner', 'a', '--on-conflict', 'overwrite'],
      {},
      '--on-conflict must be skip or rename.',
    ],
    [
      ['--mysql-url', url, '--owner', 'a', '--on-conflict='],
      {},
      '--on-conflict must be skip or rename.',
    ],
    [['--mysql-url', url, '--owner', 'a', '--owner', 'b'], {}, '--owner was given more than once.'],
    [
      ['--mysql-url', url, '--owner', 'a', '--dry-run', '--dry-run'],
      {},
      '--dry-run was given more than once.',
    ],
    [['--dry-run=yes'], {}, '--dry-run takes no value.'],
    [['--mysql-url', url, '--owner', 'a', '--bogus=secretvalue'], {}, 'Unknown argument --bogus.'],
    [['--mysql-url', url, '--owner', 'a', 'stray'], {}, 'Unexpected argument at position 5.'],
    [['--password', 'x'], {}, 'Unknown argument --password.'],
  ] as const)('exits 2 for %j %j: %s', (argv, env, text) => {
    expect(usageError([...argv], { ...env })).toBe(text);
  });

  it('writes an unknown flag through printable, cut to 40 characters', () => {
    expect(usageError(['--a\u001b[31m'])).toBe('Unknown argument --a\\u{1b}\\u{5b}31m.');
    expect(usageError([`--${'x'.repeat(60)}`])).toBe(`Unknown argument --${'x'.repeat(38)}.`);
  });

  it('never puts the value of a refused argument or a secret into the message', () => {
    const env = { YOURLS_MYSQL_PASSWORD: 'probe-password-1' };
    for (const argv of [
      [
        '--mysql-url',
        'mysql://probeuser@probehost.example.test/probedb',
        '--owner',
        'a',
        '--prefix',
        'probe-prefix',
      ],
      [
        '--mysql-url',
        'mysql://probeuser@probehost.example.test/probedb',
        '--owner',
        'a',
        '--batch-size',
        'probe-size',
      ],
      [
        '--mysql-url',
        'mysql://probeuser:probe-password-2@probehost.example.test/probedb',
        '--owner',
        'a',
      ],
      [
        '--mysql-url',
        'mysql://probeuser@probehost.example.test/probedb',
        '--owner',
        'a',
        '--on-conflict',
        'probe-mode',
      ],
    ]) {
      const text = usageError(argv, env);
      for (const secret of [
        'probeuser',
        'probehost',
        'probedb',
        'probe-password',
        'probe-prefix',
        'probe-size',
        'probe-mode',
      ]) {
        expect(text).not.toContain(secret);
      }
    }
  });
});
