import { describe, expect, it } from 'vitest';
import { countryName, flagEmoji } from './countries.js';

describe('countryName', () => {
  it('gives the English name of a country', () => {
    expect(countryName('DE')).toBe('Germany');
    expect(countryName('GB')).toBe('United Kingdom');
    expect(countryName('XK')).toBe('Kosovo');
  });

  it('gives the code itself when there is no name', () => {
    expect(countryName('ZZ')).toBe('ZZ');
    expect(countryName('AA')).toBe('AA');
    expect(countryName('not a code')).toBe('not a code');
  });
});

describe('flagEmoji', () => {
  it('writes a code as two regional-indicator symbols', () => {
    expect(flagEmoji('DE')).toBe('\u{1F1E9}\u{1F1EA}');
    expect(flagEmoji('de')).toBe('\u{1F1E9}\u{1F1EA}');
  });

  it('answers nothing for anything else', () => {
    expect(flagEmoji('')).toBe('');
    expect(flagEmoji('DEU')).toBe('');
    expect(flagEmoji('1A')).toBe('');
  });
});
