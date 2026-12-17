import { describe, expect, it, vi } from 'vitest';
import { runCli } from './run-cli.js';

function setup() {
  const out: string[] = [];
  const err: string[] = [];
  const calls = {
    serve: vi.fn(() => Promise.resolve(10)),
    migrate: vi.fn(() => Promise.resolve(11)),
    resetPassword: vi.fn<(args: readonly string[]) => Promise<number>>(() => Promise.resolve(12)),
    importYourls: vi.fn<(args: readonly string[]) => Promise<number>>(() => Promise.resolve(13)),
  };
  return {
    out,
    err,
    calls,
    deps: {
      ...calls,
      usage: 'Usage: shortforge <command>',
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: (text: string) => err.push(text) },
    },
  };
}

function expectOnly(calls: ReturnType<typeof setup>['calls'], name: keyof typeof calls | null) {
  for (const [key, fn] of Object.entries(calls)) {
    if (key === name) expect(fn).toHaveBeenCalledOnce();
    else expect(fn).not.toHaveBeenCalled();
  }
}

describe('runCli', () => {
  it.each([[[]], [['serve']]])('serves for %j and returns its exit code', async (args) => {
    const s = setup();
    expect(await runCli(args, s.deps)).toBe(10);
    expectOnly(s.calls, 'serve');
    expect(s.err).toEqual([]);
  });

  it('runs migrate and returns its exit code', async () => {
    const s = setup();
    expect(await runCli(['migrate'], s.deps)).toBe(11);
    expectOnly(s.calls, 'migrate');
  });

  it('hands the arguments of user:reset-password to its command and returns its code', async () => {
    const s = setup();
    expect(await runCli(['user:reset-password', 'alice', '--password-stdin'], s.deps)).toBe(12);
    expectOnly(s.calls, 'resetPassword');
    expect(s.calls.resetPassword).toHaveBeenCalledWith(['alice', '--password-stdin']);
  });

  it('hands every argument after import-yourls on unchanged, flags and empty values included', async () => {
    const s = setup();
    const args = ['--owner', 'alice', '--prefix=', '--help', '-h', 'serve', ''];
    expect(await runCli(['import-yourls', ...args], s.deps)).toBe(13);
    expectOnly(s.calls, 'importYourls');
    expect(s.calls.importYourls).toHaveBeenCalledWith(args);
  });

  it.each([[['help']], [['--help']], [['-h']]])(
    'prints the usage on stdout and returns 0 for %j',
    async (args) => {
      const s = setup();
      expect(await runCli(args, s.deps)).toBe(0);
      expectOnly(s.calls, null);
      expect(s.out).toEqual(['Usage: shortforge <command>\n']);
      expect(s.err).toEqual([]);
    },
  );

  it.each([
    [['no-such-command']],
    [['serve', 'now']],
    [['migrate', 'now']],
    [['help', 'now']],
    [['--help', 'migrate']],
    [['--version']],
  ])('prints the usage on stderr and returns 2 for %j, and starts nothing', async (args) => {
    const s = setup();
    expect(await runCli(args, s.deps)).toBe(2);
    expectOnly(s.calls, null);
    expect(s.err).toEqual(['Usage: shortforge <command>\n']);
    expect(s.out).toEqual([]);
  });

  // `serve` is the only entry that reaches the listener and the scheduler: the commands go
  // through `prepareCommand`, whose steps are tested in operations/startup.test.ts.
  it.each([
    [['migrate'], 'migrate'],
    [['user:reset-password', 'alice'], 'resetPassword'],
    [['import-yourls', '--help'], 'importYourls'],
  ] as const)('does not reach the serve entry for %j', async (args, name) => {
    const s = setup();
    await runCli(args, s.deps);
    expect(s.calls.serve).not.toHaveBeenCalled();
    expect(s.calls[name]).toHaveBeenCalledOnce();
  });
});
