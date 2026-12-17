import { describe, expect, it } from 'vitest';
import { detectCharset, extractTitle } from './html.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const html = (head: string): Uint8Array =>
  bytes(`<!doctype html><html><head>${head}</head></html>`);

/** Runs `work` once to warm up, then returns the milliseconds of a second run. */
function timed(work: () => unknown): number {
  work();
  const start = performance.now();
  work();
  return performance.now() - start;
}

describe('detectCharset', () => {
  it('takes the charset of the Content-Type header first', () => {
    expect(detectCharset(html('<meta charset="utf-8">'), 'text/html; charset=ISO-8859-1')).toBe(
      'windows-1252',
    );
    expect(detectCharset(html(''), 'text/html;charset="shift_jis"')).toBe('shift_jis');
  });

  it('then a byte-order mark', () => {
    expect(detectCharset(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]), 'text/html')).toBe('utf-8');
    expect(detectCharset(new Uint8Array([0xff, 0xfe, 0x41, 0]), 'text/html')).toBe('utf-16le');
    expect(detectCharset(new Uint8Array([0xfe, 0xff, 0, 0x41]), 'text/html')).toBe('utf-16be');
  });

  it('then a meta element in the first 1,024 bytes', () => {
    expect(detectCharset(html('<meta charset=iso-8859-2>'), 'text/html')).toBe('iso-8859-2');
    expect(
      detectCharset(
        html('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=Shift_JIS">'),
        'text/html',
      ),
    ).toBe('shift_jis');
    const late = bytes(`${' '.repeat(1100)}<meta charset="shift_jis">`);
    expect(detectCharset(late, 'text/html')).toBe('utf-8');
  });

  it('reads a utf-16 label in a meta element as UTF-8', () => {
    expect(detectCharset(html('<meta charset="utf-16le">'), 'text/html')).toBe('utf-8');
    expect(detectCharset(html('<meta charset="UTF-16">'), 'text/html')).toBe('utf-8');
    expect(
      detectCharset(
        html('<meta http-equiv="content-type" content="text/html; charset=utf-16be">'),
        'text/html',
      ),
    ).toBe('utf-8');
  });

  it('looks at every charset in a meta element until one has a value', () => {
    expect(
      detectCharset(html('<meta name="charset-x" content="a" charset=iso-8859-2>'), 'text/html'),
    ).toBe('iso-8859-2');
  });

  it('falls back to UTF-8 for an unknown label or none', () => {
    expect(detectCharset(html('<meta charset="no-such-charset">'), 'text/html')).toBe('utf-8');
    expect(detectCharset(html(''), 'text/html; charset=bogus')).toBe('utf-8');
    expect(detectCharset(html(''), 'text/html')).toBe('utf-8');
  });
});

describe('extractTitle', () => {
  it('finds a title with attributes, any case and tags inside', () => {
    expect(extractTitle(html('<title>Hello</title>'), 'text/html')).toBe('Hello');
    expect(extractTitle(html('<TITLE lang="en" >Hello</TITLE >'), 'text/html')).toBe('Hello');
    expect(extractTitle(html('<title>Hello <b>big</b>\n  world</title>'), 'text/html')).toBe(
      'Hello big world',
    );
  });

  it('takes the first title and ignores a tag that only starts like one', () => {
    expect(extractTitle(html('<titlebar>x</titlebar><title>Real</title>'), 'text/html')).toBe(
      'Real',
    );
    expect(extractTitle(html('<title>One</title><title>Two</title>'), 'text/html')).toBe('One');
  });

  it('decodes character references once, then cleans', () => {
    expect(
      extractTitle(
        html('<title>a &amp; b &#x27;c&#39; &eacute; &lt;i&gt;x&lt;/i&gt;</title>'),
        'text/html',
      ),
    ).toBe("a & b 'c' é x");
    expect(extractTitle(html('<title>&amp;lt;</title>'), 'text/html')).toBe('&lt;');
  });

  it('removes format characters and collapses whitespace', () => {
    expect(extractTitle(html('<title>‮ab​  \t c</title>'), 'text/html')).toBe('ab c');
  });

  it('answers null without a title, an empty one, or no closing tag', () => {
    expect(extractTitle(html('<p>none</p>'), 'text/html')).toBeNull();
    expect(extractTitle(html('<title></title>'), 'text/html')).toBeNull();
    expect(extractTitle(html('<title>  <b></b> </title>'), 'text/html')).toBeNull();
    expect(extractTitle(bytes('<title>never closed'), 'text/html')).toBeNull();
    expect(extractTitle(bytes('<title'), 'text/html')).toBeNull();
    expect(extractTitle(bytes(''), 'text/html')).toBeNull();
  });

  it('keeps 0 as a title', () => {
    expect(extractTitle(html('<title>0</title>'), 'text/html')).toBe('0');
  });

  it('decodes ISO-8859-1 and Shift_JIS pages to UTF-8', () => {
    const latin = Buffer.from('<title>café über</title>', 'latin1');
    expect(extractTitle(latin, 'text/html; charset=iso-8859-1')).toBe('café über');
    const withMeta = Buffer.concat([Buffer.from('<meta charset="ISO-8859-1">'), latin]);
    expect(extractTitle(withMeta, 'text/html')).toBe('café über');
    // こんにちは in Shift_JIS
    const sjis = Buffer.concat([
      Buffer.from('<meta http-equiv="content-type" content="text/html; charset=Shift_JIS"><title>'),
      Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]),
      Buffer.from('</title>'),
    ]);
    expect(extractTitle(sjis, 'text/html')).toBe('こんにちは');
  });

  it('reads UTF-16 by header or byte-order mark', () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('<title>héllo</title>', 'utf16le'),
    ]);
    expect(extractTitle(utf16, 'text/html')).toBe('héllo');
    expect(extractTitle(utf16.subarray(2), 'text/html; charset=utf-16')).toBe('héllo');
  });

  it('reads a page that says utf-16 in a meta element as UTF-8', () => {
    expect(extractTitle(bytes('<meta charset="utf-16"><title>héllo</title>'), 'text/html')).toBe(
      'héllo',
    );
  });

  it('cuts the raw title to 4,096 code units before decoding', () => {
    const text = 'a'.repeat(10_000);
    expect(extractTitle(html(`<title>${text}</title>`), 'text/html')).toBe('a'.repeat(1000));
    // The reference at the cut is not decoded; the part before it is.
    const padded = `${'b'.repeat(4094)}&amp;&amp;`;
    const title = extractTitle(html(`<title>${padded}</title>`), 'text/html') ?? '';
    expect(title).toBe('b'.repeat(1000));
    const short = extractTitle(html(`<title>${'&amp;'.repeat(2000)}</title>`), 'text/html') ?? '';
    // 4,096 units hold 819 whole references and the start of the next one.
    expect(Array.from(short).length).toBeLessThanOrEqual(820);
    expect(short.startsWith('&&')).toBe(true);
  });

  it('cuts the result to 1,000 code points and never inside a pair', () => {
    const title = extractTitle(html(`<title>${'😀'.repeat(1500)}</title>`), 'text/html') ?? '';
    expect(Array.from(title)).toHaveLength(1000);
    expect(title).toBe('😀'.repeat(1000));
    expect(extractTitle(html(`<title>${'x'.repeat(1001)}</title>`), 'text/html')).toBe(
      'x'.repeat(1000),
    );
  });

  it('does not leave half of a surrogate pair at the raw cut', () => {
    const title = extractTitle(html(`<title>${'a'.repeat(4095)}😀😀</title>`), 'text/html') ?? '';
    expect(Buffer.from(title).toString()).toBe(title); // no lone surrogate
  });
});

describe('extractTitle in linear time', () => {
  it('takes 64 KB of < under 50 ms', () => {
    const page = bytes('<'.repeat(64 * 1024));
    expect(timed(() => extractTitle(page, 'text/html'))).toBeLessThan(50);
    expect(extractTitle(page, 'text/html')).toBeNull();
  });

  it('takes 64 KB of < inside an open title under 50 ms', () => {
    const page = bytes(`<title>${'<'.repeat(64 * 1024)}`);
    expect(timed(() => extractTitle(page, 'text/html'))).toBeLessThan(50);
  });

  it('takes 256 KB of repeated <title> without a closing tag under 50 ms', () => {
    const page = bytes('<title>'.repeat(Math.ceil((256 * 1024) / 7)).slice(0, 256 * 1024));
    expect(timed(() => extractTitle(page, 'text/html'))).toBeLessThan(50);
    expect(extractTitle(page, 'text/html')).toBeNull();
  });

  it('takes 256 KB of repeated <meta without a > under 50 ms', () => {
    const page = bytes('<meta '.repeat(50_000));
    expect(timed(() => extractTitle(page, 'text/html'))).toBeLessThan(50);
  });

  it('takes 256 KB of &# references in a title under 50 ms', () => {
    const page = bytes(`<title>${'&#'.repeat(128 * 1024)}</title>`);
    expect(timed(() => extractTitle(page, 'text/html'))).toBeLessThan(50);
  });
});
