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
});
