import { describe, expect, it, vi } from 'vitest';
import { runCli } from './run-cli.js';

function deps(code = 0) {
  const written: string[] = [];
  const serve = vi.fn(() => Promise.resolve(code));
  return {
    written,
    serve,
    deps: {
      serve,
      usage: 'Usage: shortforge serve',
      stderr: { write: (t: string) => written.push(t) },
    },
  };
}

describe('runCli', () => {
  it.each([[[]], [['serve']]])('serves for %j and returns its exit code', async (args) => {
    const d = deps(7);
    expect(await runCli(args, d.deps)).toBe(7);
    expect(d.serve).toHaveBeenCalledOnce();
    expect(d.written).toEqual([]);
  });

  it.each([[['no-such-command']], [['serve', 'now']]])(
    'prints the usage and returns 2 for %j',
    async (args) => {
      const d = deps();
      expect(await runCli(args, d.deps)).toBe(2);
      expect(d.serve).not.toHaveBeenCalled();
      expect(d.written).toEqual(['Usage: shortforge serve\n']);
    },
  );

  // A placeholder until the operator commands exist: M5 makes it real by testing that each
  // command runs startup steps 1 to 3 and never the scheduler step. For now only `serve` can
  // reach it.
  // `serve` is the only path to the scheduler step: the commands of M5 run startup steps 1 to 3.
  it.each([
    [['migrate']],
    [['user:reset-password', 'alice']],
    [['import-yourls', '--help']],
    [['--version']],
  ])('does not reach the serve entry, and so no scheduler, for %j', async (args) => {
    const d = deps();
    expect(await runCli(args, d.deps)).toBe(2);
    expect(d.serve).not.toHaveBeenCalled();
  });
});
