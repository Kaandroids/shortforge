import { describe, expect, it } from 'vitest';
import {
  canonicalUsername,
  canonicalUsernameOrUndefined,
  normalisePassword,
  passwordSchema,
  usernameSchema,
} from './accounts.js';

describe('usernameSchema', () => {
  it.each([
    ['2 characters', 'ab', false],
    ['3 characters', 'abc', true],
    ['64 characters', 'a'.repeat(64), true],
    ['65 characters', 'a'.repeat(65), false],
    ['all allowed kinds', 'Al.ice_Smith-9', true],
    ['a space', 'al ice', false],
    ['an at sign', 'alice@example.com', false],
    ['a non-ASCII letter', 'älice', false],
    ['a full-width letter', 'ａlice', false],
    ['a newline at the end', 'alice\n', false],
    ['an empty string', '', false],
  ])('%s: %s', (_name, value, valid) => {
    expect(usernameSchema.safeParse(value).success).toBe(valid);
  });

  it('refuses a non-string', () => {
    expect(usernameSchema.safeParse(['alice']).success).toBe(false);
  });

  it('gives a message that does not echo the input', () => {
    const result = usernameSchema.safeParse('bad name!');
    expect(result.success ? '' : result.error.issues[0]?.message).toBe(
      'Use 3 to 64 characters: letters, digits, dot, underscore or hyphen',
    );
  });
});

describe('canonical username', () => {
  it('is the lower-case form', () => {
    expect(canonicalUsername('ALICE.Smith')).toBe('alice.smith');
  });

  it('is undefined for a name that cannot exist', () => {
    expect(canonicalUsernameOrUndefined('ALICE')).toBe('alice');
    expect(canonicalUsernameOrUndefined('al')).toBeUndefined();
    expect(canonicalUsernameOrUndefined('al ice')).toBeUndefined();
    // U+212A KELVIN SIGN lower-cases to ASCII k, so it must never reach a lookup.
    expect('\u212Aaan'.toLowerCase()).toBe('kaan');
    expect(canonicalUsernameOrUndefined('\u212Aaan')).toBeUndefined();
  });
});

describe('passwordSchema', () => {
  it.each([
    ['11 characters', 'a'.repeat(11), false],
    ['12 characters', 'a'.repeat(12), true],
    ['128 characters', 'a'.repeat(128), true],
    ['129 characters', 'a'.repeat(129), false],
    ['12 spaces', ' '.repeat(12), true],
    ['an empty string', '', false],
    ['513 UTF-16 units', 'a'.repeat(513), false],
    ['a huge string', 'a'.repeat(100_000), false],
  ])('%s: %s', (_name, value, valid) => {
    expect(passwordSchema.safeParse(value).success).toBe(valid);
  });

  it('counts code points, not UTF-16 units', () => {
    // 11 emoji are 22 units but 11 code points; 12 are 12 code points.
    expect(passwordSchema.safeParse('😀'.repeat(11)).success).toBe(false);
    expect(passwordSchema.safeParse('😀'.repeat(12)).success).toBe(true);
    // 128 emoji are 256 units and still valid; 129 are not.
    expect(passwordSchema.safeParse('😀'.repeat(128)).success).toBe(true);
    expect(passwordSchema.safeParse('😀'.repeat(129)).success).toBe(false);
  });

  it('counts after NFC normalisation and returns the normalised form', () => {
    const decomposed = 'é'.repeat(12); // 24 code points, 12 after NFC
    const result = passwordSchema.safeParse(decomposed);
    expect(result.success && result.data).toBe('é'.repeat(12));
    // 11 decomposed letters are 22 code points but only 11 after NFC.
    expect(passwordSchema.safeParse('é'.repeat(11)).success).toBe(false);
  });

  it('refuses a non-string', () => {
    expect(passwordSchema.safeParse(123_456_789_012).success).toBe(false);
  });

  it('normalises to NFC', () => {
    expect(normalisePassword('é')).toBe('é');
  });
});
