import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BROWSERS, OPERATING_SYSTEMS } from '../../shared/stats.js';
import { FIXTURE_ADDRESSES, writeCountryFixture } from '../test/mmdb.js';
import { openCountryDb, type CountryLookup } from './country-db.js';
import { createFieldDeriver } from './fields.js';

const chrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const iphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ipad =
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const android =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const smartTv =
  'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.0 TV Safari/537.36';
const googlebot = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

describe('deriveClickFields', () => {
  let dir: string;
  let countries: CountryLookup;
  const derive = (publicUrl = 'https://sho.rt') => createFieldDeriver({ countries, publicUrl });
  let deriveClickFields: ReturnType<typeof derive>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sf-fields-'));
    const file = join(dir, 'country.mmdb');
    writeCountryFixture(file);
    countries = openCountryDb(pathToFileURL(file));
    deriveClickFields = derive();
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers exactly the five keys', () => {
    expect(
      Object.keys(deriveClickFields(FIXTURE_ADDRESSES.gb, chrome, 'https://a.test/')).sort(),
    ).toEqual(['browser', 'country', 'device', 'os', 'referrerHost']);
    expect(Object.keys(deriveClickFields(undefined, undefined, undefined)).sort()).toEqual([
      'browser',
      'country',
      'device',
      'os',
      'referrerHost',
    ]);
  });

  it('answers all null for no input at all', () => {
    expect(deriveClickFields(undefined, undefined, undefined)).toEqual({
      country: null,
      referrerHost: null,
      browser: null,
      os: null,
      device: null,
    });
  });

  describe('country', () => {
    it.each([
      ['an IPv4 address', FIXTURE_ADDRESSES.gb, 'GB'],
      ['an IPv6 address', FIXTURE_ADDRESSES.jp, 'JP'],
      ['an IPv4-mapped IPv6 address', '::ffff:81.2.69.160', 'GB'],
      ['an IPv4-mapped address in hex form', '::ffff:5102:45a0', 'GB'],
      ['another IPv4 network', FIXTURE_ADDRESSES.us, 'US'],
    ])('comes from the file for %s', (_name, address, country) => {
      expect(deriveClickFields(address, undefined, undefined).country).toBe(country);
    });

    it.each([
      ['a private address', '10.0.0.1'],
      ['an unlisted address', '8.8.8.8'],
      ['a loopback address', '::1'],
      ['a malformed address', 'not-an-ip'],
      ['an address with a zone id', 'fe80::1%eth0'],
      ['the text unknown', 'unknown'],
      ['an empty address', ''],
      ['no address', undefined],
    ])('is null for %s', (_name, address) => {
      expect(deriveClickFields(address, undefined, undefined).country).toBeNull();
    });

    it('is null when the lookup throws, and the other fields are still derived', () => {
      const throwing = createFieldDeriver({
        countries: {
          country: () => {
            throw new Error('boom');
          },
        },
        publicUrl: 'https://sho.rt',
      });
      expect(throwing('81.2.69.160', chrome, 'https://a.test/')).toEqual({
        country: null,
        referrerHost: 'a.test',
        browser: 'Chrome',
        os: 'Windows',
        device: 'desktop',
      });
    });

    it('keeps only a two-letter upper-case code from the lookup', () => {
      const lookup = (code: string | null) =>
        createFieldDeriver({ countries: { country: () => code }, publicUrl: 'https://sho.rt' })(
          '81.2.69.160',
          undefined,
          undefined,
        ).country;
      expect(lookup('de')).toBeNull();
      expect(lookup('DEU')).toBeNull();
      expect(lookup('')).toBeNull();
      expect(lookup('DE')).toBe('DE');
    });

    it('asks the lookup for the normalised address', () => {
      const asked: string[] = [];
      const spy = createFieldDeriver({
        countries: {
          country: (address) => {
            asked.push(address);
            return null;
          },
        },
        publicUrl: 'https://sho.rt',
      });
      spy('::ffff:81.2.69.160', undefined, undefined);
      spy('fe80::1%eth0', undefined, undefined);
      spy('garbage', undefined, undefined);
      expect(asked).toEqual(['81.2.69.160']);
    });
  });

  describe('referrerHost', () => {
    it.each([
      ['none', undefined],
      ['empty', ''],
      ['not a URL', 'not a url'],
      ['an ftp URL', 'ftp://x.test/a'],
      ['an app URL', 'android-app://com.example.app'],
      ['about:blank', 'about:blank'],
      ['a mailto URL', 'mailto:a@b.test'],
      ['the host of PUBLIC_URL', 'https://sho.rt/a?b=c'],
      ['the host of PUBLIC_URL in capitals with a trailing dot', 'https://SHO.RT./x'],
      ['the host of PUBLIC_URL on another port and scheme', 'http://sho.rt:8080/x'],
      ['an IPv4 literal', 'http://192.168.1.5:8080/'],
      ['a public IPv4 literal', 'https://81.2.69.160/x'],
      ['an IPv4 literal with a trailing dot', 'http://10.0.0.1./'],
      ['an IPv6 literal', 'http://[::1]/'],
      ['a single-label host', 'http://intranet/page'],
      ['a single-label host with a trailing dot', 'http://nas./'],
      ['a .local host', 'http://printer.local/'],
      ['a .internal host', 'https://wiki.corp.internal/x'],
      ['a .lan host', 'http://router.lan:8080/'],
      ['a .home.arpa host', 'http://tv.home.arpa/'],
      ['a long IPv6 literal', 'https://[2001:db8::1]:8443/x'],
      [
        'a 300-character host',
        `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(48)}.test/`,
      ],
    ])('is null for %s', (_name, referrer) => {
      expect(deriveClickFields(undefined, undefined, referrer).referrerHost).toBeNull();
    });

    it('keeps only the host, in lower case', () => {
      expect(
        deriveClickFields(undefined, undefined, 'https://user:pw@News.Example.org:8443/a?b#c')
          .referrerHost,
      ).toBe('news.example.org');
    });

    it('writes a Unicode host in punycode', () => {
      expect(deriveClickFields(undefined, undefined, 'https://bücher.example/').referrerHost).toBe(
        'xn--bcher-kva.example',
      );
    });

    it('keeps hosts that only end like a private suffix', () => {
      expect(deriveClickFields(undefined, undefined, 'https://notlocal.com/').referrerHost).toBe(
        'notlocal.com',
      );
      expect(deriveClickFields(undefined, undefined, 'https://a.lan.example/').referrerHost).toBe(
        'a.lan.example',
      );
    });

    it('drops a trailing dot', () => {
      expect(deriveClickFields(undefined, undefined, 'http://a.test./x').referrerHost).toBe(
        'a.test',
      );
    });

    it('takes the first value of a header sent twice', () => {
      expect(
        deriveClickFields(undefined, undefined, ['https://first.test/', 'https://second.test/'])
          .referrerHost,
      ).toBe('first.test');
    });

    it('reads only the first 2,048 characters', () => {
      const long = `https://a.test/${'x'.repeat(5000)}`;
      expect(deriveClickFields(undefined, undefined, long).referrerHost).toBe('a.test');
      // A host that begins before the cut and ends after it is cut, not read in full.
      const host = `https://${'a'.repeat(2040)}.test/`;
      expect(deriveClickFields(undefined, undefined, host).referrerHost).toBeNull();
    });

    it('compares with the host of the configured PUBLIC_URL, whatever its port', () => {
      const other = derive('http://localhost:3000');
      expect(other(undefined, undefined, 'http://localhost/x').referrerHost).toBeNull();
      expect(other(undefined, undefined, 'https://sho.rt/x').referrerHost).toBe('sho.rt');
    });
  });

  describe('browser, operating system and device', () => {
    it.each([
      ['desktop Chrome', chrome, 'Chrome', 'Windows', 'desktop'],
      ['iPhone Safari', iphone, 'Safari', 'iOS', 'mobile'],
      ['an iPad', ipad, 'Safari', 'iOS', 'tablet'],
      ['Android Chrome', android, 'Chrome', 'Android', 'mobile'],
      ['a smart TV', smartTv, 'Other', 'Other', 'other'],
      ['Googlebot', googlebot, 'Other', 'Other', 'bot'],
    ])('reads %s', (_name, userAgent, browser, os, device) => {
      const fields = deriveClickFields(undefined, userAgent, undefined);
      expect([fields.browser, fields.os, fields.device]).toEqual([browser, os, device]);
    });

    it('is null for a missing or empty user agent', () => {
      for (const userAgent of [undefined, '']) {
        const fields = deriveClickFields(undefined, userAgent, undefined);
        expect([fields.browser, fields.os, fields.device]).toEqual([null, null, null]);
      }
    });

    it('stores no free text of a user agent: an unknown name is Other', () => {
      const fields = deriveClickFields(undefined, 'Acme-Tracker-u12345/1.0 (x)', undefined);
      expect(fields).toMatchObject({ browser: 'Other', os: 'Other', device: 'other' });
      expect(JSON.stringify(fields)).not.toContain('Acme');
    });

    it('takes the first value of a header sent twice', () => {
      const fields = deriveClickFields(undefined, [chrome, iphone], undefined);
      expect(fields).toMatchObject({ browser: 'Chrome', os: 'Windows' });
    });

    it('only ever answers names of the fixed lists', () => {
      for (const userAgent of [chrome, iphone, ipad, android, smartTv, googlebot, 'curl/8.0']) {
        const fields = deriveClickFields(undefined, userAgent, undefined);
        expect(BROWSERS).toContain(fields.browser);
        expect(OPERATING_SYSTEMS).toContain(fields.os);
      }
    });

    it('cuts the user agent to 512 characters before both libraries', () => {
      const padding = 'x'.repeat(600);
      // A bot marker and a browser name after character 512 are not seen.
      const late = deriveClickFields(
        undefined,
        `Mozilla/5.0 (X11; Linux x86_64) ${padding} Googlebot/2.1 Firefox/127.0`,
        undefined,
      );
      expect(late).toMatchObject({ browser: 'Other', os: 'Linux' });
      expect(late.device).not.toBe('bot');
      // The same markers before character 512 are seen.
      const early = deriveClickFields(
        undefined,
        `Mozilla/5.0 (X11; Linux x86_64) Googlebot/2.1 ${padding}`,
        undefined,
      );
      expect(early.device).toBe('bot');
    });
  });

  it('does not throw and stays fast on a 16 KB user agent and a 16 KB referrer', () => {
    const userAgent = `${chrome} ${'a'.repeat(16 * 1024)}`;
    const referrer = `https://a.test/${'b'.repeat(16 * 1024)}`;
    deriveClickFields(FIXTURE_ADDRESSES.gb, userAgent, referrer); // warm-up
    const started = performance.now();
    const fields = deriveClickFields(FIXTURE_ADDRESSES.gb, userAgent, referrer);
    expect(performance.now() - started).toBeLessThan(5);
    expect(fields).toMatchObject({ country: 'GB', referrerHost: 'a.test', browser: 'Chrome' });
  });
});

describe('openCountryDb', () => {
  const logged = () => {
    const calls: { level: string; message: unknown; fields?: unknown }[] = [];
    return {
      calls,
      log: {
        warn: (message: unknown) => calls.push({ level: 'warn', message }),
        error: (fields: unknown, message: unknown) =>
          calls.push({ level: 'error', message, fields }),
      } as unknown as Parameters<typeof openCountryDb>[1],
    };
  };

  it('answers null for everything and warns once when the file is missing', () => {
    const { calls, log } = logged();
    const lookup = openCountryDb(pathToFileURL(join(tmpdir(), 'sf-no-such-file.mmdb')), log);
    expect(lookup.country('81.2.69.160')).toBeNull();
    expect(lookup.country('81.2.69.161')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.level).toBe('warn');
  });

  it('answers null for everything and logs one error when the file is not a country database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sf-garbage-'));
    try {
      const file = join(dir, 'garbage.mmdb');
      writeFileSync(file, 'this is not an MMDB file');
      const { calls, log } = logged();
      const lookup = openCountryDb(pathToFileURL(file), log);
      expect(lookup.country('81.2.69.160')).toBeNull();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.level).toBe('error');
      // Only the errno code is logged, never the error object, its message or the path.
      expect(Object.keys(calls[0]?.fields as object)).toEqual(['code']);
      expect(JSON.stringify(calls)).not.toContain('garbage');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not throw without a logger', () => {
    expect(
      openCountryDb(pathToFileURL(join(tmpdir(), 'sf-no-such-file.mmdb'))).country('1.2.3.4'),
    ).toBeNull();
  });
});
