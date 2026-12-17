import { describe, expect, it } from 'vitest';
import { resolvePrefixShorten } from './prefix.js';

const encoded = (target: string) => `/admin/new?url=${encodeURIComponent(target)}`;

describe('resolvePrefixShorten', () => {
  it('keeps the query string inside the encoded url', () => {
    expect(resolvePrefixShorten('/https://example.com/a?b=1&c=2')).toBe(
      '/admin/new?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2',
    );
  });

  it.each([
    ['/http://x', 'http://x'],
    ['/https://x', 'https://x'],
    ['/https:/x', 'https://x'],
    ['/http:/x/y', 'http://x/y'],
    ['/HTTPS://x', 'https://x'],
    ['/Http://X/Path', 'http://X/Path'],
  ])('resolves %s', (raw, target) => {
    expect(resolvePrefixShorten(raw)).toBe(encoded(target));
  });

  it('takes the rest as received, still percent-encoded', () => {
    expect(resolvePrefixShorten('/https://example.com/%E2%82%AC?q=a%20b')).toBe(
      encoded('https://example.com/%E2%82%AC?q=a%20b'),
    );
  });

  it.each(['/https:', '/https://', '/ftp://x', '//https://x', '/abc', '/', '', '/xhttps://x'])(
    'gives nothing for %j',
    (raw) => {
      expect(resolvePrefixShorten(raw)).toBeUndefined();
    },
  );
});
