import { describe, expect, it } from 'vitest';
import { t } from './strings.js';

describe('t', () => {
  it('returns the catalogue text for a key', () => {
    expect(t('commands.resetUsage')).toBe(
      'Usage: shortforge user:reset-password USERNAME [--password-stdin]',
    );
  });

  it('replaces each placeholder with its parameter, numbers included', () => {
    expect(t('startup.nodeVersion', { version: '24.1.0' })).toBe(
      'Shortforge needs Node.js 22; this is Node.js 24.1.0.',
    );
    expect(t('config.error.required', { name: 'PUBLIC_URL' })).toBe('PUBLIC_URL is required');
  });

  it('throws for a key that is not in the catalogue', () => {
    // @ts-expect-error a key built at run time can be wrong
    expect(() => t('no.such.key')).toThrow('Unknown string key');
    // @ts-expect-error inherited properties are not keys
    expect(() => t('toString')).toThrow('Unknown string key');
  });

  it('throws for a placeholder without a parameter', () => {
    expect(() => t('startup.nodeVersion')).toThrow('needs the parameter version');
  });
});
