import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from './test/database.js';

// Runs the production `serve` in a child process (src/server/test/serve-fixture.ts) on a free
// port, against a database of its own that startup migrates.
let testDb: TestDatabase;
let baseEnv: Record<string, string>;

interface Child {
  process: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; after: number }>;
}

function start(env: Record<string, string>): Child {
  // With `FORBID_OUTBOUND` set, every outbound HTTP call of the child is reported on stderr.
  const preload =
    env['FORBID_OUTBOUND'] === undefined ? [] : ['./src/server/test/forbid-outbound.ts'];
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      ...preload.flatMap((file) => ['--import', file]),
      'src/server/test/serve-fixture.ts',
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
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

describe.skipIf(skipWithoutDatabase)('shortforge serve, started and stopped', () => {
  beforeAll(async () => {
    testDb = await createTestDatabase();
    baseEnv = {
      PATH: process.env['PATH'] ?? '',
      PUBLIC_URL: 'http://localhost:3000',
      DATABASE_URL: testDb.url,
      LOG_LEVEL: 'info',
    };
  });

  afterAll(async () => {
    await testDb.drop();
  });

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

  it('makes no outbound call during the real startup and while serving', async () => {
    const child = start({ ...baseEnv, FORBID_OUTBOUND: '1' });
    const port = await listening(child);
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
    child.process.kill('SIGTERM');
    expect((await child.exited).code).toBe(0);
    expect(child.stderr()).not.toContain('OUTBOUND');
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

  it('warns once while TRUST_PROXY is unset, and not when it is set', async () => {
    const unset = start(baseEnv);
    await listening(unset);
    unset.process.kill('SIGTERM');
    await unset.exited;
    const warnings = unset
      .stdout()
      .split('\n')
      .filter((line) => line.includes('TRUST_PROXY is not set'));
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0] ?? '{}')).toMatchObject({ level: 40 });

    for (const value of ['none', '10.213.0.2']) {
      const child = start({ ...baseEnv, TRUST_PROXY: value });
      await listening(child);
      child.process.kill('SIGTERM');
      await child.exited;
      expect(child.stdout()).not.toContain('TRUST_PROXY is not set');
    }
  }, 60_000);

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

  it('applies the migrations at startup and logs each file with its duration', async () => {
    const own = await createTestDatabase();
    try {
      const child = start({ ...baseEnv, DATABASE_URL: own.url });
      await listening(child);
      child.process.kill('SIGTERM');
      await child.exited;
      const line = child
        .stdout()
        .split('\n')
        .find((text) => text.includes('migration applied'));
      expect(JSON.parse(line ?? '{}')).toMatchObject({ level: 30, migration: '0000_settings' });
      // Only the setup token's hash: no user exists yet, and no other setting is written.
      const rows = await own.database.pool.query('SELECT key FROM settings');
      expect(rows.rows).toEqual([{ key: 'setup_token_hash' }]);
    } finally {
      await own.drop();
    }
  }, 30_000);

  it('writes the setup token at fatal log level and stores only its hash', async () => {
    const own = await createTestDatabase();
    try {
      const child = start({ ...baseEnv, DATABASE_URL: own.url, LOG_LEVEL: 'fatal' });
      await listening(child);
      child.process.kill('SIGTERM');
      await child.exited;
      const line = child
        .stdout()
        .split('\n')
        .find((text) => text.includes('setup.token'));
      const entry = JSON.parse(line ?? '{}') as { event?: string; token?: string };
      expect(entry.event).toBe('setup.token');
      expect(entry.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const rows = await own.database.pool.query<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'setup_token_hash'",
      );
      expect(rows.rows[0]?.value).toBe(
        createHash('sha256')
          .update(entry.token ?? '')
          .digest('hex'),
      );
      expect(JSON.stringify(rows.rows)).not.toContain(entry.token);
    } finally {
      await own.drop();
    }
  }, 30_000);

  it('stops before listening, naming the key, when settings hold an unknown key', async () => {
    const own = await createTestDatabase();
    try {
      const first = start({ ...baseEnv, DATABASE_URL: own.url });
      await listening(first);
      first.process.kill('SIGTERM');
      await first.exited;
      await own.database.pool.query(
        `INSERT INTO settings (key, value) VALUES ('mystery', '"x"'::jsonb)`,
      );
      const child = start({ ...baseEnv, DATABASE_URL: own.url });
      const exit = await child.exited;
      expect(exit.code).toBe(1);
      expect(child.stdout()).toContain('Setting \\"mystery\\" is not known to this version.');
      expect(child.stdout()).not.toContain('listening');
    } finally {
      await own.drop();
    }
  }, 40_000);

  it('stops before listening with the newer-image message when the database knows more', async () => {
    const own = await createTestDatabase();
    try {
      const first = start({ ...baseEnv, DATABASE_URL: own.url });
      await listening(first);
      first.process.kill('SIGTERM');
      await first.exited;
      await own.database.pool.query(
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('x', 4102444800000)`,
      );
      const child = start({ ...baseEnv, DATABASE_URL: own.url });
      const exit = await child.exited;
      expect(exit.code).toBe(1);
      expect(child.stdout()).toContain('run the newer image');
      expect(child.stdout()).not.toContain('listening');
    } finally {
      await own.drop();
    }
  }, 40_000);

  it('exits 143 within a second of SIGTERM while waiting for an unreachable database', async () => {
    const secret = 'unreachable-secret-probe';
    const url = ['postgres', '://', 'u', ':', secret, '@', '127.0.0.1:1/none'].join('');
    const child = start({ ...baseEnv, DATABASE_URL: url });
    // Wait for the first failed attempt (a slow runner may take longer to start the child).
    for (let waited = 0; waited < 15_000; waited += 100) {
      if (child.stdout().includes('database not reachable (attempt 1 of 10)')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(child.stdout()).toContain('database not reachable (attempt 1 of 10)');
    child.process.kill('SIGTERM');
    const exit = await child.exited;
    expect(exit.code).toBe(143);
    expect(exit.after).toBeLessThan(1000);
    expect(child.stdout()).not.toContain(secret);
    expect(child.stdout()).not.toContain('attempt 3 of 10');
  }, 30_000);
});
