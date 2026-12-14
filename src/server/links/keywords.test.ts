import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEYWORD_ALPHABET, randomKeyword } from './keywords.js';

afterEach(() => {
  vi.doUnmock('node:crypto');
  vi.resetModules();
});

describe('randomKeyword', () => {
  it('has lower case letters and digits only, and no - or _', () => {
    expect(KEYWORD_ALPHABET).toBe('abcdefghijklmnopqrstuvwxyz0123456789');
    for (const length of [1, 5, 100]) {
      const keyword = randomKeyword(length);
      expect(keyword).toHaveLength(length);
      expect(keyword).toMatch(/^[a-z0-9]+$/);
    }
  });

  it('uses every character of the alphabet', () => {
    const seen = new Set(randomKeyword(5000));
    expect(seen.size).toBe(36);
  });

  it('draws each character with crypto.randomInt(36)', async () => {
    const randomInt = vi.fn<(max: number) => number>();
    randomInt.mockReturnValueOnce(0).mockReturnValueOnce(35).mockReturnValueOnce(10);
    vi.resetModules();
    vi.doMock('node:crypto', async (importOriginal) => ({
      ...(await importOriginal<typeof import('node:crypto')>()),
      randomInt,
    }));
    const fresh = await import('./keywords.js');
    expect(fresh.randomKeyword(3)).toBe('a9k');
    expect(randomInt).toHaveBeenCalledTimes(3);
    expect(randomInt).toHaveBeenCalledWith(36);
  });
});
