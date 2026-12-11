import { describe, expect, it } from 'vitest';
import { apiKeyPrefix, isApiKeyShaped, randomApiKey } from './tokens.js';

describe('API key format', () => {
  it('is sf_ plus 43 base64url characters, 46 in all, and differs every time', () => {
    const key = randomApiKey();
    expect(key).toMatch(/^sf_[A-Za-z0-9_-]{43}$/);
    expect(key).toHaveLength(46);
    expect(randomApiKey()).not.toBe(key);
  });

  it('has a display prefix of its first 8 characters', () => {
    const key = randomApiKey();
    expect(apiKeyPrefix(key)).toBe(key.slice(0, 8));
    expect(apiKeyPrefix(key)).toMatch(/^sf_[A-Za-z0-9_-]{5}$/);
  });

  it.each([
    ['a good key', `sf_${'a'.repeat(43)}`, true],
    ['one character short', `sf_${'a'.repeat(42)}`, false],
    ['one character long', `sf_${'a'.repeat(44)}`, false],
    ['another prefix', `xf_${'a'.repeat(43)}`, false],
    ['an upper-case prefix', `SF_${'a'.repeat(43)}`, false],
    ['a character outside base64url', `sf_${'a'.repeat(42)}+`, false],
    ['a trailing newline', `sf_${'a'.repeat(43)}\n`, false],
    ['empty', '', false],
  ])('judges %s', (_name, value, expected) => {
    expect(isApiKeyShaped(value)).toBe(expected);
  });
});
