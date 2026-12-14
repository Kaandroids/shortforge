import { randomInt } from 'node:crypto';

/** The characters of a generated keyword. Generated keywords have no `-` or `_` and no capitals. */
export const KEYWORD_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A random keyword of `length` characters; the project's only random-string function for keywords. */
export function randomKeyword(length: number): string {
  let keyword = '';
  for (let i = 0; i < length; i++) keyword += KEYWORD_ALPHABET[randomInt(KEYWORD_ALPHABET.length)];
  return keyword;
}
