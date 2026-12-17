import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiKey } from '../accounts/index.js';
import { createTestUser, fakePasswords } from '../test/accounts.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { runMigrate } from './migrate.js';
import { runResetPassword } from './reset-password.js';

// Distinctive values: none of them may appear on stdout or stderr.
const oldPassword = 'probe-old-password-5c1e7a90';
const newPassword = 'probe-new-password-d93b42f6';

const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {
  entries: { tag: string }[];
};
const tags = journal.entries.map((entry) => entry.tag);

function streams() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: { write: (text: string) => out.push(text) },
    stderr: { write: (text: string) => err.push(text) },
    logLines: () =>
      err
        .join('')
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe.skipIf(skipWithoutDatabase)('operator commands against PostgreSQL', () => {
  let testDb: TestDatabase;
  const env = () => ({
    PUBLIC_URL: 'https://sho.rt.test',
    DATABASE_URL: testDb.url,
    LOG_LEVEL: 'info',
  });

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });
  afterAll(async () => {
    await testDb.drop();
  });

  describe('migrate', () => {
    it('prints every tag on an empty database, then Nothing to apply, and exits 0 both times', async () => {
      expect(tags.length).toBeGreaterThan(0);
      const first = streams();
      expect(await runMigrate({ env: env(), stdout: first.stdout, logStream: first.stderr })).toBe(
        0,
      );
      expect(first.out.join('')).toBe(`${tags.join('\n')}\n`);
      // The log lines go to stderr, never to stdout.
      expect(first.logLines().filter((line) => line['msg'] === 'migration applied')).toHaveLength(
        tags.length,
      );

      const second = streams();
      expect(
        await runMigrate({ env: env(), stdout: second.stdout, logStream: second.stderr }),
      ).toBe(0);
      expect(second.out.join('')).toBe('Nothing to apply\n');
    });

    it('exits 1 with the message on stderr and nothing on stdout for an unknown applied migration', async () => {
      await testDb.database.db.execute(
        sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('unknown', 99999999999999)`,
      );
      const s = streams();
      try {
        expect(await runMigrate({ env: env(), stdout: s.stdout, logStream: s.stderr })).toBe(1);
      } finally {
        await testDb.database.db.execute(
          sql`DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'unknown'`,
        );
      }
      expect(s.out).toEqual([]);
      expect(s.logLines().some((line) => String(line['msg']).includes('does not know'))).toBe(true);
    });

    it('exits 1 for an invalid configuration, naming the variable, before the database is touched', async () => {
      const s = streams();
      const code = await runMigrate({
        env: { PUBLIC_URL: 'not a url', DATABASE_URL: testDb.url },
        stdout: s.stdout,
        logStream: s.stderr,
      });
      expect(code).toBe(1);
      expect(s.out).toEqual([]);
      expect(s.err.join('')).toContain('PUBLIC_URL');
      expect(s.err.join('')).not.toContain(testDb.url);
    });
  });

  describe('user:reset-password', () => {
    const db = () => testDb.database.db;
    const hashOf = async (userId: string): Promise<string> =>
      (
        await db().execute<{ password_hash: string }>(
          sql`SELECT password_hash FROM users WHERE id = ${userId}`,
        )
      ).rows[0]?.password_hash ?? '';
    const count = async (table: 'sessions' | 'api_keys', userId: string): Promise<number> =>
      (
        await db().execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE user_id = ${userId}`,
        )
      ).rows[0]?.n ?? -1;

    beforeAll(async () => {
      const s = streams();
      await runMigrate({ env: env(), stdout: s.stdout, logStream: s.stderr });
    });
    beforeEach(async () => {
      await db().execute(sql`DELETE FROM users`);
    });

    function stdinLine(text: string): PassThrough {
      const stdin = new PassThrough();
      stdin.end(text);
      return stdin;
    }

    async function seedUser(name = 'target') {
      const user = await createTestUser(db(), {
        username: name,
        password: oldPassword,
        passwords: fakePasswords(),
      });
      await db().execute(
        sql`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
            VALUES (${'a'.repeat(64)}, ${user.id}, now(), now(), now() + interval '1 day'),
                   (${'b'.repeat(64)}, ${user.id}, now(), now(), now() + interval '1 day')`,
      );
      await createApiKey(db(), { userId: user.id, name: 'ci' }, { actor: null });
      return user;
    }

    it('with --password-stdin changes the hash, ends the sessions, keeps the keys, audits on stderr and prints the success line', async () => {
      const user = await seedUser();
      const before = await hashOf(user.id);
      const s = streams();
      const code = await runResetPassword(['TARGET', '--password-stdin'], {
        env: env(),
        stdin: stdinLine(`${newPassword}\r\n`),
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(0);
      expect(s.out).toEqual(['Password changed. All sessions of the user were ended.\n']);
      const after = await hashOf(user.id);
      expect(after).not.toBe(before);
      expect(after).toMatch(/^\$argon2id\$/);
      expect(await count('sessions', user.id)).toBe(0);
      expect(await count('api_keys', user.id)).toBe(1);
      const audit = s.logLines().find((line) => line['event'] === 'user.password_reset');
      expect(audit).toMatchObject({
        actorId: 'operator',
        actorUsername: 'operator',
        targetUserId: user.id,
        targetUsername: 'target',
      });
      const everything = [...s.out, ...s.err].join('');
      expect(everything).not.toContain(newPassword);
      expect(everything).not.toContain(oldPassword);
    });

    it('exits 1 for an unknown user before reading the password', async () => {
      await seedUser();
      const stdin = new PassThrough();
      const s = streams();
      const code = await runResetPassword(['nobody', '--password-stdin'], {
        env: env(),
        stdin,
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(1);
      expect(s.err.join('')).toContain('No user is named nobody.\n');
      expect(s.out).toEqual([]);
      // Nothing was read: the stream has no consumer and is not flowing.
      expect(stdin.readableFlowing).not.toBe(true);
    });

    it('writes an unknown name with control characters as escapes', async () => {
      const s = streams();
      const code = await runResetPassword(['\u001b[31mred', '--password-stdin'], {
        env: env(),
        stdin: stdinLine(''),
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(1);
      expect(s.err.join('')).not.toContain('\u001b');
      expect(s.err.join('')).toContain('\\u{1b}');
    });

    it('exits 1 with the rule text for an 11-character password and leaves the hash and sessions', async () => {
      const user = await seedUser();
      const before = await hashOf(user.id);
      const s = streams();
      const code = await runResetPassword(['target', '--password-stdin'], {
        env: env(),
        stdin: stdinLine(`${'a'.repeat(11)}\n`),
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(1);
      expect(s.err.join('')).toContain('Use 12 to 128 characters');
      expect(s.out).toEqual([]);
      expect(await hashOf(user.id)).toBe(before);
      expect(await count('sessions', user.id)).toBe(2);
      expect(s.logLines().some((line) => line['event'] === 'user.password_reset')).toBe(false);
    });

    it('exits 1 for a line over 4 KiB and leaves the hash', async () => {
      const user = await seedUser();
      const before = await hashOf(user.id);
      const s = streams();
      const code = await runResetPassword(['target', '--password-stdin'], {
        env: env(),
        stdin: stdinLine(`${'a'.repeat(4097)}\n`),
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(1);
      expect(s.err.join('')).toContain('The password is too long.');
      expect(await hashOf(user.id)).toBe(before);
    });

    it('exits 2 with a hint for --password-stdin on a terminal, and reads nothing', async () => {
      const user = await seedUser();
      const before = await hashOf(user.id);
      const stdin = Object.assign(new PassThrough(), { isTTY: true });
      const s = streams();
      const code = await runResetPassword(['target', '--password-stdin'], {
        env: env(),
        stdin,
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(2);
      expect(s.err.join('')).toContain('-T');
      expect(await hashOf(user.id)).toBe(before);
    });

    it('exits 2 without a terminal and without the flag, after the user is found', async () => {
      await seedUser();
      const s = streams();
      const code = await runResetPassword(['target'], {
        env: env(),
        stdin: stdinLine(`${newPassword}\n`),
        stdout: s.stdout,
        stderr: s.stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(2);
      expect(s.err.join('')).toContain(
        'No terminal to ask for the password: use --password-stdin.',
      );
    });

    function terminalStdin(answers: string[]) {
      const stdin = Object.assign(new PassThrough(), {
        isTTY: true,
        setRawMode: () => undefined,
      });
      return { stdin, answers };
    }

    it('on a terminal asks twice on stderr without echo and resets', async () => {
      const user = await seedUser();
      const { stdin } = terminalStdin([]);
      const s = streams();
      let prompts = 0;
      const stderr = {
        write: (text: string) => {
          s.err.push(text);
          if (text.endsWith(': ')) {
            prompts += 1;
            setImmediate(() => stdin.write(`${newPassword}\r`));
          }
        },
      };
      const code = await runResetPassword(['target'], {
        env: env(),
        stdin,
        stdout: s.stdout,
        stderr,
        logStream: s.stderr,
      });
      expect(code).toBe(0);
      expect(prompts).toBe(2);
      expect(s.err.join('')).toContain('New password: ');
      expect(s.err.join('')).toContain('Repeat the new password: ');
      expect(s.err.join('')).not.toContain(newPassword);
      expect(s.out).toEqual(['Password changed. All sessions of the user were ended.\n']);
      expect(await count('sessions', user.id)).toBe(0);
    });

    it('on a terminal exits 1 for two different answers and for Ctrl-C, leaving the hash', async () => {
      const user = await seedUser();
      const before = await hashOf(user.id);
      for (const [replies, message] of [
        [[`${newPassword}\r`, `${newPassword}x\r`], 'The passwords do not match.'],
        [['\u0003'], 'Cancelled.'],
      ] as const) {
        const { stdin } = terminalStdin([]);
        const s = streams();
        let step = 0;
        const stderr = {
          write: (text: string) => {
            s.err.push(text);
            if (text.endsWith(': ')) {
              const reply = replies[step++] ?? '';
              setImmediate(() => stdin.write(reply));
            }
          },
        };
        const code = await runResetPassword(['target'], {
          env: env(),
          stdin,
          stdout: s.stdout,
          stderr,
          logStream: s.stderr,
        });
        expect(code).toBe(1);
        expect(s.err.join('')).toContain(message);
        expect(s.out).toEqual([]);
        expect(await hashOf(user.id)).toBe(before);
      }
    });
  });
});
