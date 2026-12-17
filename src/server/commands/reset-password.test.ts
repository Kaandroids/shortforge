import { describe, expect, it } from 'vitest';
import { parseResetArgs, runResetPassword } from './reset-password.js';

describe('parseResetArgs', () => {
  it('takes one username', () => {
    expect(parseResetArgs(['alice'])).toEqual({ username: 'alice', passwordStdin: false });
  });

  it('takes --password-stdin before or after the username', () => {
    expect(parseResetArgs(['alice', '--password-stdin'])).toEqual({
      username: 'alice',
      passwordStdin: true,
    });
    expect(parseResetArgs(['--password-stdin', 'alice'])).toEqual({
      username: 'alice',
      passwordStdin: true,
    });
  });

  it.each([
    [[]],
    [['--password-stdin']],
    [['alice', 'bob']],
    [['alice', '--password']],
    [['alice', '--password=secret-value']],
    [['alice', '--password-stdin', '--password-stdin']],
    [['alice', '-p']],
    [['alice', '--unknown']],
  ])('refuses %j', (args) => {
    expect(parseResetArgs(args)).toBeNull();
  });
});

describe('runResetPassword usage errors', () => {
  it('prints the usage on stderr and returns 2 before anything is prepared', async () => {
    const err: string[] = [];
    let prepared = false;
    const code = await runResetPassword(['alice', 'bob'], {
      env: {},
      stdin: process.stdin,
      stdout: { write: () => true },
      stderr: { write: (text) => err.push(text) },
      prepare: () => {
        prepared = true;
        return Promise.resolve(null);
      },
    });
    expect(code).toBe(2);
    expect(err).toEqual(['Usage: shortforge user:reset-password USERNAME [--password-stdin]\n']);
    expect(prepared).toBe(false);
  });
});
