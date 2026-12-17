import { describe, expect, it } from 'vitest';
import { keywordOfPath } from './PublicStatsRoot.js';

describe('keywordOfPath', () => {
  it.each([
    ['/abc+', 'abc'],
    ['/abc+/', 'abc'],
    ['/Abc%2B', 'Abc'],
    ['/a_b-1%2b/', 'a_b-1'],
  ])('reads %s as %s', (path, keyword) => {
    expect(keywordOfPath(path)).toBe(keyword);
  });

  it.each(['/abc', '/+', '/abc+all', '/abc/def+', '/', `/${'a'.repeat(101)}+`])(
    'reads %s as no keyword',
    (path) => {
      expect(keywordOfPath(path)).toBeUndefined();
    },
  );
});
