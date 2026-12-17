import { describe, expect, it, vi } from 'vitest';
import { bookmarkletCode } from './bookmarklet.js';

/** Runs the bookmarklet with a fake page and returns what it passed to `window.open`. */
function run(publicUrl: string, page: { href: string; title: string }) {
  const open = vi.fn();
  const code = bookmarkletCode(publicUrl).slice('javascript:'.length);
  // The test is the one place that runs the generated code, with a fake page.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function('window', 'location', 'document', `return ${code}`) as (
    ...args: unknown[]
  ) => void;
  run({ open }, { href: page.href }, { title: page.title });
  return open.mock.calls[0] as [string, string, string];
}

describe('bookmarkletCode', () => {
  it('is a javascript address that carries the origin and no credential', () => {
    const code = bookmarkletCode('https://sho.rt');
    expect(code.startsWith('javascript:(function(){')).toBe(true);
    expect(code).toContain('"https://sho.rt/admin/new?url="');
    expect(code).not.toMatch(/cookie|token|password|authorization|session/i);
  });

  it('opens the form in a new tab with noopener, the page address and the title encoded', () => {
    const [address, target, features] = run('https://sho.rt', {
      href: 'https://example.com/a?b=1&c=2#frag',
      title: `Tom & Jerry #1 "quoted" 'single'`,
    });
    expect(target).toBe('_blank');
    expect(features).toBe('noopener');
    const url = new URL(address);
    expect(url.origin + url.pathname).toBe('https://sho.rt/admin/new');
    expect(url.searchParams.get('url')).toBe('https://example.com/a?b=1&c=2#frag');
    expect(url.searchParams.get('title')).toBe(`Tom & Jerry #1 "quoted" 'single'`);
    expect(address).toContain(`url=${encodeURIComponent('https://example.com/a?b=1&c=2#frag')}`);
  });

  it('cannot be broken out of by a quote or a backslash in the origin', () => {
    const hostile = `https://sho.rt"+alert(1)+"\\`;
    const [address] = run(hostile, { href: 'https://x.test/', title: 't' });
    expect(address.startsWith(`${hostile}/admin/new?url=`)).toBe(true);
    expect(bookmarkletCode(hostile)).toContain(JSON.stringify(`${hostile}/admin/new?url=`));
  });

  it('writes a percent sign as %25, since the browser decodes a javascript: address', () => {
    const code = bookmarkletCode('https://sho.rt/%41');
    expect(code).toContain('"https://sho.rt/%2541/admin/new?url="');
    expect(code).not.toContain('%41');
  });
});
