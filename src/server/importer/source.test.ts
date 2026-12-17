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
