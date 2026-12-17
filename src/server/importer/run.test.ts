import { describe, expect, it, vi } from 'vitest';
import { runImportCommand, type ImportDeps, type ImportIo } from './index.js';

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
