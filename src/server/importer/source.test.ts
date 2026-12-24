import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeMysql, type FakeMysql } from '../test/fake-mysql.js';
import { openYourlsSource, SourceError } from './source.js';

let fake: FakeMysql | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe('SourceError', () => {
  it('carries a sanitised code and a fixed message, and no cause', () => {
    const error = new SourceError('ER_ACCESS_DENIED_ERROR');
    expect(error.code).toBe('ER_ACCESS_DENIED_ERROR');
    expect(error.message).toBe('YOURLS source error');
    expect(error.cause).toBeUndefined();
    expect(new SourceError("ER_X'; DROP").code).toBe('unknown');
  });
});

describe('openYourlsSource against a server that asks for the password in clear text', () => {
  it('refuses with AUTH_PLUGIN_REFUSED and sends no password', async () => {
    fake = await startFakeMysql();
    const password = 'probe-clear-text-password-31ac';
    const error = await openYourlsSource({
      target: { user: 'reader', host: '127.0.0.1', port: fake.port, database: 'yourls' },
      password,
      prefix: 'yourls_',
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).code).toBe('AUTH_PLUGIN_REFUSED');
    expect((error as SourceError).message).toBe('YOURLS source error');
    const sent = Buffer.concat(fake.received);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.includes(Buffer.from(password))).toBe(false);
    // Nothing follows the authentication switch request.
    expect(fake.afterSwitch()).toBe(0);
  });
});

describe('openYourlsSource resolves the host before connecting', () => {
  it('connects only to the address the resolver answered and checked, never by a second lookup', async () => {
    fake = await startFakeMysql();
    const asked: string[] = [];
    const error = await openYourlsSource({
      // A name that the system resolver does not know: only the seam can place it.
      target: { user: 'reader', host: 'yourls-db.invalid', port: fake.port, database: 'yourls' },
      password: 'probe',
      prefix: 'yourls_',
      resolveHost: (host) => {
        asked.push(host);
        return Promise.resolve(['127.0.0.1']);
      },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(asked).toEqual(['yourls-db.invalid']);
    // The fake server was reached: it asks for the clear-text password, which is refused.
    expect((error as SourceError).code).toBe('AUTH_PLUGIN_REFUSED');
    expect(fake.received.length).toBeGreaterThan(0);
  });

  it.each([[['203.0.113.5']], [['10.0.0.5', '203.0.113.5']], [['2001:db8::1']]])(
    'refuses ssl=required for a name without a dot that resolves to %j, before connecting',
    async (addresses) => {
      fake = await startFakeMysql();
      const error = await openYourlsSource({
        target: {
          user: 'reader',
          host: 'yourls-db',
          port: fake.port,
          database: 'yourls',
          ssl: { mode: 'required' },
        },
        password: 'probe',
        prefix: 'yourls_',
        resolveHost: () => Promise.resolve(addresses),
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(SourceError);
      expect((error as SourceError).code).toBe('SSL_REQUIRED_PUBLIC');
      expect(fake.received).toEqual([]);
    },
  );

  it.each([[['203.0.113.5']], [['10.0.0.5', '203.0.113.5']], [['2001:db8::1']]])(
    'refuses a host that resolves to %j without ssl, before connecting',
    async (addresses) => {
      fake = await startFakeMysql();
      const error = await openYourlsSource({
        target: { user: 'reader', host: 'db.example.com', port: fake.port, database: 'yourls' },
        password: 'probe',
        prefix: 'yourls_',
        resolveHost: () => Promise.resolve(addresses),
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(SourceError);
      expect((error as SourceError).code).toBe('PLAINTEXT_PUBLIC');
      expect(fake.received).toEqual([]);
    },
  );

  it('still connects without ssl to a host that resolves only to private addresses', async () => {
    fake = await startFakeMysql();
    const error = await openYourlsSource({
      target: { user: 'reader', host: 'yourls-db', port: fake.port, database: 'yourls' },
      password: 'probe',
      prefix: 'yourls_',
      resolveHost: () => Promise.resolve(['127.0.0.1']),
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect((error as SourceError).code).not.toBe('PLAINTEXT_PUBLIC');
    expect(fake.received.length).toBeGreaterThan(0);
  });

  it('answers a failed lookup as a SourceError with its code and no host', async () => {
    const error = await openYourlsSource({
      target: { user: 'probeuser', host: 'probehost', port: 3306, database: 'probedb' },
      password: undefined,
      prefix: 'yourls_',
      resolveHost: () =>
        Promise.reject(
          Object.assign(new Error('getaddrinfo ENOTFOUND probehost'), {
            code: 'ENOTFOUND',
            hostname: 'probehost',
          }),
        ),
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect((error as SourceError).code).toBe('ENOTFOUND');
    expect(JSON.stringify(error)).not.toContain('probe');
    expect(String(error)).not.toContain('probe');
  });

  it('gives up on a lookup that runs over the connect timeout, with ETIMEDOUT', async () => {
    const started = Date.now();
    const error = await openYourlsSource({
      target: { user: 'r', host: 'yourls-db', port: 3306, database: 'd' },
      password: undefined,
      prefix: '',
      connectTimeoutMs: 50,
      // A resolver that never answers.
      resolveHost: () => new Promise<string[]>(() => undefined),
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).code).toBe('ETIMEDOUT');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses an empty answer or one that is not an address', async () => {
    for (const answer of [[], ['not-an-address']]) {
      const error = await openYourlsSource({
        target: { user: 'r', host: 'yourls-db', port: 3306, database: 'd' },
        password: undefined,
        prefix: '',
        resolveHost: () => Promise.resolve(answer),
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect((error as SourceError).code).toBe('ENOTFOUND');
    }
  });

  it('does not resolve for ssl=verify: the driver connects by name for the certificate check', async () => {
    let asked = false;
    await openYourlsSource({
      target: {
        user: 'r',
        host: '127.0.0.1',
        port: 1,
        database: 'd',
        ssl: { mode: 'verify' },
      },
      password: undefined,
      prefix: '',
      resolveHost: () => {
        asked = true;
        return Promise.resolve(['127.0.0.1']);
      },
    }).catch(() => undefined);
    expect(asked).toBe(false);
  });
});

describe('openYourlsSource without a server', () => {
  it('answers ECONNREFUSED as a SourceError with no host in it', async () => {
    const error = await openYourlsSource({
      target: { user: 'probeuser', host: '127.0.0.1', port: 1, database: 'probedb' },
      password: 'probe-password',
      prefix: 'yourls_',
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).code).toBe('ECONNREFUSED');
    expect(JSON.stringify(error)).not.toContain('127.0.0.1');
    expect(String(error)).not.toContain('probe');
  });

  it('refuses an unreadable ssl-ca file with CA_UNREADABLE before connecting', async () => {
    const error = await openYourlsSource({
      target: {
        user: 'r',
        host: '127.0.0.1',
        port: 1,
        database: 'd',
        ssl: { mode: 'verify', ca: '/nonexistent/probe-ca.pem' },
      },
      password: undefined,
      prefix: '',
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect((error as SourceError).code).toBe('CA_UNREADABLE');
  });

  it('refuses a prefix with another character', async () => {
    await expect(
      openYourlsSource({
        target: { user: 'r', host: '127.0.0.1', port: 1, database: 'd' },
        password: undefined,
        prefix: 'a`b',
      }),
    ).rejects.toBeInstanceOf(SourceError);
  });
});

describe('the mysql2 dependency', () => {
  it('is pinned to an exact version above the fixes of the 2024 advisories, which has disableEval', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const version = manifest.dependencies['mysql2'] ?? '';
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
    expect(major > 3 || (major === 3 && (minor > 9 || (minor === 9 && patch >= 8)))).toBe(true);
    const typings = readFileSync('node_modules/mysql2/typings/mysql/lib/Connection.d.ts', 'utf8');
    expect(typings).toContain('disableEval');
  });
});
