import { describe, expect, it } from 'vitest';
import {
  checkKeyword,
  checkTitle,
  checkUrl,
  cleanTitle,
  isReservedKeyword,
  linkSchema,
  normalizeUrl,
  RESERVED_KEYWORDS,
} from './links.js';

const SITE = 'https://sho.rt';
const code = (raw: string, publicUrl = SITE): string | undefined => {
  const checked = checkUrl(raw, publicUrl);
  return checked.ok ? undefined : checked.code;
};

describe('checkUrl', () => {
  it('accepts http and https in any case and stores the trimmed input as given', () => {
    const checked = checkUrl('  HTTP://Example.COM/Path?Q=1#Frag  ', SITE);
    expect(checked).toMatchObject({ ok: true, url: 'HTTP://Example.COM/Path?Q=1#Frag' });
    expect(code('https://example.com')).toBeUndefined();
  });

  it('counts 2,048 and 2,049 code points, not code units', () => {
    const base = 'https://example.com/';
    expect(code(base + 'a'.repeat(2048 - base.length))).toBeUndefined();
    expect(code(base + 'a'.repeat(2049 - base.length))).toBe('url_too_long');
    // 4-byte characters: 2,048 code points are 4,096 code units
    expect(code(base + '😀'.repeat(2048 - base.length))).toBeUndefined();
    expect(code(base + '😀'.repeat(2049 - base.length))).toBe('url_too_long');
  });

  it.each([
    ['empty', ''],
    ['only whitespace', ' \t\n '],
  ])('refuses %s as invalid', (_name, raw) => {
    expect(code(raw)).toBe('url_invalid');
  });

  it.each([
    ['no scheme', 'example.com'],
    ['no scheme with a path', 'example.com/a'],
    ['mailto', 'mailto:x@example.com'],
    ['ftp', 'ftp://example.com/x'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:text/html,x'],
    ['a scheme in upper case', 'FTP://example.com'],
  ])('refuses %s as url_scheme', (_name, raw) => {
    expect(code(raw)).toBe('url_scheme');
  });

  it.each([
    ['http: without slashes', 'http:example.com'],
    ['one slash', 'https:/example.com'],
    ['a space in the host', 'https://a b/'],
    ['a space in the path', 'https://example.com/a b'],
    ['a tab', 'https://example.com/a\tb'],
    ['a newline', 'https://example.com/a\nb'],
    ['a backslash', 'https://example.com\\@evil.test/'],
    ['a right-to-left override', 'https://example.com/\u202eabc'],
    ['an isolate', 'https://example.com/\u2066abc'],
    ['an arabic letter mark', 'https://example.com/\u061c'],
    ['a zero-width space', 'https://example.com/a\u200bb'],
    ['a zero-width joiner', 'https://example.com/a\u200db'],
    ['a soft hyphen', 'https://exam\u00adple.com/'],
    ['a word joiner', 'https://example.com/a\u2060b'],
    ['a byte-order mark', 'https://example.com/a\ufeffb'],
    ['a left-to-right mark', 'https://example.com/a\u200eb'],
    ['an embedding', 'https://example.com/a\u202ab'],
    ['a delete character', 'https://example.com/\u007f'],
    ['an empty authority', 'https:///path'],
    ['an empty authority and a query', 'https://?a=1'],
    ['four slashes', 'https:////path'],
    ['an invalid port', 'https://example.com:99999/'],
    ['an invalid host character', 'https://exa<mple.com/'],
  ])('refuses %s as url_invalid', (_name, raw) => {
    expect(code(raw)).toBe('url_invalid');
  });

  it('refuses a user name or password with its own message', () => {
    for (const raw of [
      'https://user:pass@example.com/',
      'https://user@example.com/',
      'https://@example.com/',
      'https://:@example.com/',
    ]) {
      expect(checkUrl(raw, SITE)).toMatchObject({
        ok: false,
        code: 'url_invalid',
        message: 'links.urlCredentials',
      });
    }
    // An @ after the authority is ordinary text.
    expect(code('https://example.com/a@b')).toBeUndefined();
    expect(code('https://example.com/?u=a@b')).toBeUndefined();
  });

  it('refuses the host of the site with any scheme, port and one trailing dot', () => {
    for (const raw of [
      'https://sho.rt/x',
      'http://SHO.RT:8443/x',
      'https://sho.rt./x',
      'https://sho.rt:443',
    ]) {
      expect(code(raw)).toBe('short_url_loop');
    }
    expect(code('https://other.sho.rt/x')).toBeUndefined();
    expect(code('https://sho.rt.example/x')).toBeUndefined();
    expect(code('https://sho.rt../x')).toBe('short_url_loop');
    expect(code('https://sho.rt.../x')).toBe('short_url_loop');
  });

  it('compares a site on a port or an IPv6 address by host name', () => {
    expect(code('http://localhost:9/x', 'http://localhost:3000')).toBe('short_url_loop');
    expect(code('http://[::1]:9/x', 'http://[::1]:3000')).toBe('short_url_loop');
  });

  it('returns the host, lower case and without the trailing dot', () => {
    expect(checkUrl('https://EXAMPLE.com./a', SITE)).toMatchObject({ host: 'example.com' });
    expect(checkUrl('https://[::1]/a', SITE)).toMatchObject({ host: '[::1]' });
  });
});

describe('normalizeUrl', () => {
  it.each([
    ['https://EXAMPLE.com:443/a', 'https://example.com/a'],
    ['http://example.com:80/a', 'http://example.com/a'],
    ['https://example.com./a', 'https://example.com/a'],
    ['HTTPS://Example.Com/A', 'https://example.com/A'],
    ['https://example.com', 'https://example.com/'],
    ['https://example.com:8080', 'https://example.com:8080/'],
    ['https://example.com/a#x', 'https://example.com/a#x'],
    ['https://example.com/a?b=1&c=2', 'https://example.com/a?b=1&c=2'],
    ['https://example.com/a/../b', 'https://example.com/a/../b'],
    ['https://example.com/a b'.replace(' ', '%20'), 'https://example.com/a%20b'],
    ['https://bücher.example/', 'https://xn--bcher-kva.example/'],
    ['https://[2001:DB8::1]:443/a', 'https://[2001:db8::1]/a'],
    ['https://example.com/€', 'https://example.com/€'],
  ])('%s becomes %s', (raw, expected) => {
    expect(normalizeUrl(raw)).toBe(expected);
  });

  it('treats /a and /a#x as two URLs and the two spellings of one URL as one', () => {
    expect(normalizeUrl('https://example.com/a')).not.toBe(normalizeUrl('https://example.com/a#x'));
    expect(normalizeUrl('https://example.com')).toBe(normalizeUrl('https://example.com/'));
    expect(normalizeUrl('https://bücher.example/')).toBe(
      normalizeUrl('https://xn--bcher-kva.example/'),
    );
  });
});

describe('keywords', () => {
  it.each(['abc', 'ABC', 'a-b_c', '-', '_', '0', 'a'.repeat(100), 'Ünï'.length ? 'x9' : ''])(
    'accepts %s',
    (keyword) => {
      expect(checkKeyword(keyword)).toEqual({ ok: true });
    },
  );

  it('refuses a keyword of 101 characters, an empty one and other characters', () => {
    for (const keyword of ['a'.repeat(101), '', 'a b', 'a.b', 'a/b', 'ä', 'a\n', 'a%20b']) {
      expect(checkKeyword(keyword)).toMatchObject({ ok: false, code: 'keyword_invalid' });
    }
  });

  it('refuses every reserved word in every case, and anything that starts with a dot', () => {
    for (const word of RESERVED_KEYWORDS) {
      for (const form of [word, word.toUpperCase(), word[0]?.toUpperCase() + word.slice(1)]) {
        expect(checkKeyword(form)).toMatchObject({ ok: false, code: 'keyword_reserved' });
        expect(isReservedKeyword(form)).toBe(true);
      }
    }
    for (const word of ['Admin', 'API', '.well-known', 'robots.txt', 'setup', '.', '.a']) {
      expect(checkKeyword(word)).toMatchObject({ ok: false, code: 'keyword_reserved' });
    }
  });

  it('checks reserved words before characters, and passes near misses', () => {
    expect(checkKeyword('a.b')).toMatchObject({ code: 'keyword_invalid' });
    expect(checkKeyword('admins')).toEqual({ ok: true });
    expect(checkKeyword('my-api')).toEqual({ ok: true });
    expect(isReservedKeyword('setup2')).toBe(false);
  });
});

describe('cleanTitle', () => {
  it('removes tags, collapses whitespace and trims', () => {
    expect(cleanTitle('  <b>Hello</b>\n\t  <i>world</i>  ')).toBe('Hello world');
    expect(cleanTitle('<script>alert(1)</script>x')).toBe('alert(1)x');
  });

  it('turns control characters into spaces and removes format characters', () => {
    expect(cleanTitle('a\u0000b\u0007c')).toBe('a b c');
    expect(cleanTitle('a\u200bb\u202ec\u2066d\ufeffe')).toBe('abcde');
  });

  it('keeps 0 and does not decode character references', () => {
    expect(cleanTitle('0')).toBe('0');
    expect(cleanTitle('a &amp; b')).toBe('a &amp; b');
  });

  it('may answer an empty string', () => {
    expect(cleanTitle('<b></b> \n')).toBe('');
  });

  it('works in linear time on hostile input', () => {
    const inputs = ['<'.repeat(64 * 1024), '<a'.repeat(32 * 1024), '<a '.repeat(20_000) + '>'];
    cleanTitle('warm up');
    for (const input of inputs) {
      const start = performance.now();
      cleanTitle(input);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });
});

describe('checkTitle', () => {
  it('cleans the title', () => {
    expect(checkTitle(' <b>Hi</b> ')).toEqual({ ok: true, title: 'Hi' });
    expect(checkTitle('')).toEqual({ ok: true, title: '' });
    expect(checkTitle('0')).toEqual({ ok: true, title: '0' });
  });

  it('refuses a raw title above 4,000 code points before cleaning', () => {
    // 4,001 code points that would clean to nothing
    expect(checkTitle('<b>'.repeat(1334))).toMatchObject({ ok: false, code: 'title_too_long' });
    expect(checkTitle(' '.repeat(4000))).toEqual({ ok: true, title: '' });
    expect(checkTitle(' '.repeat(4001))).toMatchObject({ ok: false, code: 'title_too_long' });
    expect(checkTitle('😀'.repeat(4000))).toMatchObject({ ok: false, code: 'title_too_long' });
    expect(checkTitle('😀'.repeat(1000))).toMatchObject({ ok: true });
    expect(checkTitle('x'.repeat(10 ** 6))).toMatchObject({ ok: false, code: 'title_too_long' });
  });

  it('refuses a title of more than 1,000 code points after cleaning', () => {
    expect(checkTitle('a'.repeat(1000))).toMatchObject({ ok: true });
    expect(checkTitle('a'.repeat(1001))).toMatchObject({ ok: false, code: 'title_too_long' });
    expect(checkTitle(`<b>${'a'.repeat(1001)}</b>`)).toMatchObject({ ok: false });
  });
});

describe('linkSchema', () => {
  it('accepts a link object and has no member for an address or an agent', () => {
    const link = {
      id: 1,
      keyword: 'abc',
      url: 'https://example.com/',
      title: null,
      shortUrl: 'https://sho.rt/abc',
      clickCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdBy: null,
    };
    expect(linkSchema.parse(link)).toEqual(link);
    expect(Object.keys(linkSchema.shape).sort()).toEqual(Object.keys(link).sort());
  });

  it('accepts only an http or https short URL', () => {
    const link = {
      id: 1,
      keyword: 'abc',
      url: 'https://example.com/',
      title: null,
      clickCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdBy: null,
    };
    for (const shortUrl of ['http://sho.rt/abc', 'https://sho.rt/abc']) {
      expect(linkSchema.safeParse({ ...link, shortUrl }).success).toBe(true);
    }
    for (const shortUrl of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//sho.rt/abc',
      'sho.rt/abc',
    ]) {
      expect(linkSchema.safeParse({ ...link, shortUrl }).success).toBe(false);
    }
  });
});
