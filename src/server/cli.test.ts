import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// Runs the entry through tsx, as `pnpm dev` does. Only the paths that do not start the server.
function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', ...args], {
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const crashScript = `
import { installCrashHandlers } from './src/server/operations/index.ts';
installCrashHandlers(process);
setTimeout(() => {
  throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), { code: 'ECONNREFUSED', address: '10.0.0.5', port: 3306 });
}, 0);
`;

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
    expect(result.stderr).toContain('Usage: shortforge <command>\n');
  });

  it.runIf(onNode22)('prints the usage on stdout and exits 0 for help', () => {
    const result = run('help');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('user:reset-password USERNAME [--password-stdin]');
    expect(result.stderr).toBe('');
  });

  it.runIf(onNode22)('exits 2 for import-yourls without a database to prepare', () => {
    expect(run('import-yourls').status).toBe(2);
  });

  // The crash handlers are installed before any command runs, and they log through the
  // serializer, never as raw text.
  it.runIf(onNode22)('logs a crash as one fatal JSON line without the error message', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', crashScript], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    const line = JSON.parse(result.stderr.trim()) as Record<string, unknown>;
    expect(line).toMatchObject({ level: 60, msg: 'process crashed' });
    expect(result.stderr).not.toContain('10.0.0.5');
  });

  it.runIf(onNode22)('prints the usage and exits 2 for serve with extra arguments', () => {
    expect(run('serve', 'now').status).toBe(2);
  });
});
