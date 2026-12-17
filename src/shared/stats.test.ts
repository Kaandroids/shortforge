import { describe, expect, it } from 'vitest';
import { BROWSERS, clickFieldsSchema, DEVICES, OPERATING_SYSTEMS } from './stats.js';

const valid = {
  country: 'DE',
  referrerHost: 'news.example.org',
  browser: 'Chrome',
  os: 'Windows',
  device: 'desktop',
};

describe('clickFieldsSchema', () => {
  it('accepts valid fields and all null', () => {
    expect(clickFieldsSchema.safeParse(valid).success).toBe(true);
    expect(
      clickFieldsSchema.safeParse({
        country: null,
        referrerHost: null,
        browser: null,
        os: null,
        device: null,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['country', 'de'],
    ['country', 'DEU'],
    ['country', ''],
    ['referrerHost', ''],
    ['referrerHost', 'News.Example.org'],
    ['referrerHost', `${'a'.repeat(254)}`],
    ['browser', 'Acme-Tracker'],
    ['browser', 'chrome'],
    ['os', 'Plan 9'],
    ['device', 'robot'],
  ])('refuses %s %j', (field, value) => {
    const result = clickFieldsSchema.safeParse({ ...valid, [field]: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([field]);
  });

  it('accepts a host of 253 characters', () => {
    expect(clickFieldsSchema.safeParse({ ...valid, referrerHost: 'a'.repeat(253) }).success).toBe(
      true,
    );
  });

  it('keeps every listed name within 64 characters and ends each list with Other', () => {
    for (const name of [...BROWSERS, ...OPERATING_SYSTEMS]) {
      expect(name.length).toBeLessThanOrEqual(64);
    }
    expect(BROWSERS.at(-1)).toBe('Other');
    expect(OPERATING_SYSTEMS.at(-1)).toBe('Other');
    expect(DEVICES).toEqual(['desktop', 'mobile', 'tablet', 'bot', 'other']);
  });
});
