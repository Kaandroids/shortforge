import { describe, expect, it } from 'vitest';
import { isLocalAddress, mayBeLocalHost, parseSourceUrl } from './source-url.js';

function ok(raw: string) {
  const result = parseSourceUrl(raw);
  if (!result.ok) throw new Error(result.message);
  return result;
}

function message(raw: string): string {
  const result = parseSourceUrl(raw);
  if (result.ok) throw new Error('expected a refusal');
  return result.message;
}

describe('parseSourceUrl', () => {
  it('reads user, host, port and database, and defaults the port to 3306', () => {
    expect(ok('mysql://reader@db.example.test:3307/yourls').target).toEqual({
      user: 'reader',
      host: 'db.example.test',
      port: 3307,
      database: 'yourls',
    });
    expect(ok('mysql://reader@db.example.test/yourls').target.port).toBe(3306);
  });

  it('accepts mariadb:// and percent-decodes the user and the database', () => {
    const { target } = ok('mariadb://re%40der@db.example.test/your%20ls');
    expect(target.user).toBe('re@der');
    expect(target.database).toBe('your ls');
  });

  it('accepts an IPv6 host without its brackets', () => {
    expect(ok('mysql://reader@[::1]:3306/yourls').target.host).toBe('::1');
  });

  it.each([
    [' mysql://reader:secret@db.example.test/yourls'],
    ['\tmysql://reader:secret@db.example.test/yourls'],
    ['my\tsql://reader:secret@db.example.test/yourls'],
    ['mysql:/\t/reader:secret@db.example.test/yourls'],
    ['mysql://reader:sec\nret@db.example.test/yourls'],
    ['mysql://reader:secret@db.example.test/yourls\n'],
    ['mysql://reader:secret@db.example.test/yourls'],
    ['mysql://reader:@db.example.test/yourls'],
    ['mariadb://:secret@db.example.test/yourls'],
  ])('refuses a password in %s, with no part of the URL in the message', (raw) => {
    const text = message(raw);
    expect(text).toBe('Do not put the password in the URL: set YOURLS_MYSQL_PASSWORD instead.');
  });

  it.each([
    ['not a url', 'use mysql://user@host:port/database'],
    ['postgres://reader@db.example.test/yourls', 'use mysql://user@host:port/database'],
    ['mysql://db.example.test/yourls', 'use mysql://user@host:port/database'],
    ['mysql://reader@/yourls', 'use mysql://user@host:port/database'],
    ['mysql://reader@db.example.test:0/yourls', 'use mysql://user@host:port/database'],
    ['mysql://reader@db.example.test', 'the database name is missing'],
    ['mysql://reader@db.example.test/', 'the database name is missing'],
    ['mysql://reader@db.example.test/a/b', 'use mysql://user@host:port/database'],
    ['mysql://reader@db.example.test/yourls#x', 'use mysql://user@host:port/database'],
    ['mysql://reader@db.example.test/yourls?ssl=no', 'ssl must be required or verify'],
    [
      'mysql://reader@db.example.test/yourls?ssl=verify&ssl=required',
      'ssl must be required or verify',
    ],
    ['mysql://reader@db.example.test/yourls?charset=latin1', 'unknown parameter charset'],
    [
      'mysql://reader@db.example.test/yourls?ssl-ca=/etc/ca.pem',
      'ssl-ca needs ssl=verify and an absolute path',
    ],
    [
      'mysql://reader@db.example.test/yourls?ssl=required&ssl-ca=/etc/ca.pem',
      'ssl-ca needs ssl=verify and an absolute path',
    ],
    [
      'mysql://reader@db.example.test/yourls?ssl=verify&ssl-ca=ca.pem',
      'ssl-ca needs ssl=verify and an absolute path',
    ],
  ])('refuses %s', (raw, rule) => {
    expect(message(raw)).toBe(`The YOURLS database URL is not valid: ${rule}.`);
  });

  it('reads ssl=verify with and without a CA file', () => {
    expect(ok('mysql://reader@db.example.test/yourls?ssl=verify').target.ssl).toEqual({
      mode: 'verify',
    });
    expect(
      ok('mysql://reader@db.example.test/yourls?ssl=verify&ssl-ca=/run/yourls-ca.pem').target.ssl,
    ).toEqual({ mode: 'verify', ca: '/run/yourls-ca.pem' });
  });

  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.5',
    '192.168.1.1',
    'yourls-db',
    'host.docker.internal',
    'localhost',
    '[::1]',
    '[fd00::5]',
  ])('accepts ssl=required for the local host %s, with a warning', (host) => {
    const result = ok(`mysql://reader@${host}/yourls?ssl=required`);
    expect(result.target.ssl).toEqual({ mode: 'required' });
    expect(result.warnings).toHaveLength(1);
  });

  it.each([
    ['db.example.com', 'a domain name'],
    ['203.0.113.5', 'a public address'],
    ['172.32.0.1', 'a public address'],
    ['[2001:db8::1]', 'a public address'],
  ])('refuses ssl=required for %s and names only the kind of host', (host, kind) => {
    const text = message(`mysql://reader@${host}/yourls?ssl=required`);
    expect(text).toBe(
      `ssl=required does not check the server's certificate: use ssl=verify for ${kind}.`,
    );
  });

  it('echoes a parameter name only through printable, cut to 40 characters', () => {
    const text = message(`mysql://reader@db.example.test/yourls?${'x'.repeat(60)}=1`);
    expect(text).toBe(`The YOURLS database URL is not valid: unknown parameter ${'x'.repeat(40)}.`);
    expect(message('mysql://reader@db.example.test/yourls?a%1Bb=1')).toContain('a\\u{1b}b');
  });

  it('never puts the user, host or database of a refused URL into the message', () => {
    for (const raw of [
      'mysql://probeuser@probehost.example.com/probedb?ssl=required',
      'mysql://probeuser@probehost.example.com/probedb?ssl=bogus',
      'mysql://probeuser@probehost.example.com/probedb/deeper',
      'mysql://probeuser:probepass@probehost.example.com/probedb',
    ]) {
      const text = message(raw);
      for (const secret of ['probeuser', 'probehost', 'probedb', 'probepass']) {
        expect(text).not.toContain(secret);
      }
    }
  });
});

describe('isLocalAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.1.1',
    '::1',
    'fd5f:213::2',
    'fc00::1',
    'fe80::1',
    '::ffff:10.0.0.5',
    // The same mapped addresses written in hex.
    '::ffff:a00:5',
    '::ffff:7f00:1',
    '::FFFF:C0A8:101',
    '0:0:0:0:0:ffff:ac10:1',
  ])('answers true for the loopback or private address %s', (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    '203.0.113.5',
    '0.0.0.0',
    '172.32.0.1',
    '100.64.0.1',
    '2001:db8::1',
    '::ffff:203.0.113.5',
    '::ffff:cb00:7105',
    '::ffff:0:0',
    // Not an address at all.
    'yourls-db',
    'localhost',
    'host.docker.internal',
    '',
  ])('answers false for %j', (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });
});

describe('mayBeLocalHost', () => {
  it('takes an address by its range and a name without a dot only as a candidate', () => {
    expect(mayBeLocalHost('10.0.0.1')).toBe(true);
    expect(mayBeLocalHost('203.0.113.5')).toBe(false);
    expect(mayBeLocalHost('yourls-db')).toBe(true);
    expect(mayBeLocalHost('localhost')).toBe(true);
    expect(mayBeLocalHost('host.docker.internal')).toBe(true);
    expect(mayBeLocalHost('db.example.com')).toBe(false);
  });
});
