import { spawn, type ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// Runs the production `serve` in a child process (src/server/test/serve-fixture.ts) on a free
// port. The database is never reached: the pool connects only when a query runs.
const baseEnv = {
  PATH: process.env['PATH'] ?? '',
  PUBLIC_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgres://127.0.0.1:1/shortforge',
  LOG_LEVEL: 'info',
};

interface Child {
  process: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; after: number }>;
}

function start(env: Record<string, string>): Child {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/test/serve-fixture.ts'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; after: number }>(
    (resolve) => {
      let signalledAt = 0;
      child.on('exit', (code, signal) =>
        resolve({ code, signal, after: Date.now() - signalledAt }),
      );
      child.kill = ((original) => (killSignal?: NodeJS.Signals | number) => {
        signalledAt = Date.now();
        return original(killSignal);
      })(child.kill.bind(child));
    },
  );
  return { process: child, stdout: () => out, stderr: () => err, exited };
}

async function listening(child: Child): Promise<number> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const match = /^listening (\d+)$/m.exec(child.stdout());
    if (match) return Number(match[1]);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the server did not start: ${child.stdout()} ${child.stderr()}`);
}

describe('shortforge serve, started and stopped', () => {
  it('answers, then on SIGTERM refuses new connections, finishes a request in flight and exits 0', async () => {
    const child = start(baseEnv);
    const port = await listening(child);
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/`, { redirect: 'manual' })).status).toBe(302);

    const slow = fetch(`${base}/slow`, { headers: { connection: 'close' } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    child.process.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));

    await expect(fetch(`${base}/healthz`, { headers: { connection: 'close' } })).rejects.toThrow();
    const response = await slow;
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('done');

    const exit = await child.exited;
    expect(exit.code).toBe(0);
    expect(exit.after).toBeLessThan(8000);
    expect(child.stdout()).toContain('shutting down');
  }, 30_000);

  it('stops on SIGINT too', async () => {
    const child = start(baseEnv);
    await listening(child);
    child.process.kill('SIGINT');
    expect((await child.exited).code).toBe(0);
  }, 30_000);

  it('runs the startup once and logs the warning for an http address on another host', async () => {
    const child = start({ ...baseEnv, PUBLIC_URL: 'http://links.example.com' });
    await listening(child);
    child.process.kill('SIGTERM');
    await child.exited;
    const warnings = child
      .stdout()
      .split('\n')
      .filter((line) => line.includes('session cookies will not be marked secure'));
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0] ?? '{}')).toMatchObject({ level: 40 });
  }, 30_000);

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
    'https://links.example.com',
  ])(
    'logs no cookie warning for %s',
    async (publicUrl) => {
      const child = start({ ...baseEnv, PUBLIC_URL: publicUrl });
      await listening(child);
      child.process.kill('SIGTERM');
      await child.exited;
      expect(child.stdout()).not.toContain('will not be marked secure');
    },
    30_000,
  );

  it('exits 1 with one message naming every faulty variable and no value, before listening', async () => {
    const secret = 'secret-probe-9f3';
    const databaseUrl = ['mysql', '://', 'app', ':', secret, '@', 'db/app'].join('');
    const child = start({
      ...baseEnv,
      DATABASE_URL: databaseUrl,
      KEYWORD_LENGTH: '6.5',
      PUBLIC_URL: 'https://links.example.com/path',
    });
    const exit = await child.exited;
    expect(exit.code).toBe(1);
    const output = child.stdout() + child.stderr();
    expect(child.stderr()).toBe(
      'Configuration error: PUBLIC_URL must be an http or https address without a path, query, fragment or credentials; DATABASE_URL must be a URL that starts with postgres: or postgresql:; KEYWORD_LENGTH must be an integer from 1 to 100.\n',
    );
    expect(output).not.toContain(secret);
    expect(output).not.toContain('listening');
    expect(child.stdout()).toBe('');
  }, 30_000);
});
