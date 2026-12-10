import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// Runs the entry through tsx, as `pnpm dev` does. Only the paths that do not start the server.
function run(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', ...args], {
    encoding: 'utf8',
  });
  return { status: result.status, stderr: result.stderr };
}

const onNode22 = process.versions.node.startsWith('22.');

describe('shortforge command', () => {
  // The Node.js check comes before any other import, so on another major version it is the
  // only thing that runs, whatever the arguments are.
  it.skipIf(onNode22)('stops with a message on a Node.js version other than 22', () => {
    const result = run('no-such-command');
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      `Shortforge needs Node.js 22; this is Node.js ${process.versions.node}.\n`,
    );
  });

  it.runIf(onNode22)('prints the usage and exits 2 for an unknown command', () => {
    const result = run('no-such-command');
    expect(result.status).toBe(2);
    expect(result.stderr).toBe('Usage: shortforge serve\n');
  });

  it.runIf(onNode22)('prints the usage and exits 2 for serve with extra arguments', () => {
    expect(run('serve', 'now').status).toBe(2);
  });
});
