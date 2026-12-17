/**
 * Writes every character outside letters, digits, `_`, `-` and `.` as `\u{hex}` and cuts the
 * result to `max` characters, so that stored or typed text cannot send control sequences to a
 * terminal.
 */
export function printable(text: string, max: number): string {
  let result = '';
  for (const character of text) {
    const piece = /^[\p{L}\p{N}_.-]$/u.test(character)
      ? character
      : `\\u{${character.codePointAt(0)?.toString(16) ?? '0'}}`;
    // An escape is never cut in half: it is left out whole when it does not fit.
    if (result.length + piece.length > max) break;
    result += piece;
  }
  return result;
}

const codePattern = /^[A-Z0-9_]{1,64}$/;

/** The value when it is a short upper-case code such as `ER_ACCESS_DENIED_ERROR`, else `unknown`. */
export function safeCode(value: unknown): string {
  return typeof value === 'string' && codePattern.test(value) ? value : 'unknown';
}
