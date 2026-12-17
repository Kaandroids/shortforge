const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

/** The English name of a country code; the code itself when it has no name. */
export function countryName(code: string): string {
  try {
    const name = names.of(code);
    return name === undefined || name === 'Unknown Region' ? code : name;
  } catch {
    return code;
  }
}

/** The flag of a two-letter code as two regional-indicator symbols; decorative. */
export function flagEmoji(code: string): string {
  if (!/^[A-Za-z]{2}$/.test(code)) return '';
  return [...code.toUpperCase()]
    .map((letter) => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65))
    .join('');
}
