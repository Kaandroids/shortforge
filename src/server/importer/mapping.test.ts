import { describe, expect, it } from 'vitest';
import { printable, safeCode } from './mapping.js';

describe('printable', () => {
  it('keeps letters, digits, underscore, hyphen and dot', () => {
    expect(printable('Alice_b-9.x', 64)).toBe('Alice_b-9.x');
  });

  it('writes an escape sequence and other control characters as \\u{hex}', () => {
    expect(printable('\u001b[31mred\u001b[0m', 64)).toBe('\\u{1b}\\u{5b}31mred\\u{1b}\\u{5b}0m');
    expect(printable('a\nb‮c d', 64)).toBe('a\\u{a}b\\u{202e}c\\u{20}d');
    expect(printable('\u{1f600}', 64)).toBe('\\u{1f600}');
  });

  it('cuts the result to the maximum', () => {
    expect(printable('abcdef', 3)).toBe('abc');
    // A whole escape (`\\u{1b}` is 6 characters) or nothing of it.
    expect(printable('\u001b\u001b\u001b', 8)).toBe('\\u{1b}');
    expect(printable('a\u001b', 4)).toBe('a');
    expect(printable('a\u001b', 7)).toBe('a\\u{1b}');
  });
});

describe('safeCode', () => {
  it('answers a short upper-case code unchanged', () => {
    expect(safeCode('ER_ACCESS_DENIED_ERROR')).toBe('ER_ACCESS_DENIED_ERROR');
    expect(safeCode('ECONNREFUSED')).toBe('ECONNREFUSED');
  });

  it.each(['ER_X; rm', '', 'lower', 'A'.repeat(65), 42, undefined, null])(
    'answers unknown for %j',
    (value) => {
      expect(safeCode(value)).toBe('unknown');
    },
  );
});
