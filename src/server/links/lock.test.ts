import { describe, expect, it } from 'vitest';
import { urlLockKey } from './lock.js';

describe('urlLockKey', () => {
  it('is stable and a signed 32-bit integer', () => {
    // SHA-256("") starts with e3b0c442
    expect(urlLockKey('')).toBe(0xe3b0c442 - 2 ** 32);
    expect(urlLockKey('https://example.com/a')).toBe(urlLockKey('https://example.com/a'));
    for (const url of ['a', 'b', 'https://example.com/', 'https://example.com/€']) {
      const key = urlLockKey(url);
      expect(Number.isInteger(key)).toBe(true);
      expect(key).toBeGreaterThanOrEqual(-(2 ** 31));
      expect(key).toBeLessThan(2 ** 31);
    }
  });

  it('differs for different URLs', () => {
    expect(urlLockKey('https://example.com/a')).not.toBe(urlLockKey('https://example.com/b'));
  });
});
