import { describe, expect, it } from 'vitest';
import {
  BROWSERS,
  bucketStart,
  clickFieldsSchema,
  countPoints,
  DEVICES,
  isRealDay,
  nextBucketStart,
  OPERATING_SYSTEMS,
  STATS_BOUNDS,
} from './stats.js';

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

describe('statistics buckets', () => {
  it('names real days from 1970 on', () => {
    expect(isRealDay('2026-02-28')).toBe(true);
    expect(isRealDay('2024-02-29')).toBe(true);
    expect(isRealDay('1970-01-01')).toBe(true);
    for (const bad of [
      '2026-02-30',
      '2026-13-01',
      '1969-12-31',
      '2026-2-3',
      '',
      'today',
      '2026-01-01T00',
    ]) {
      expect(isRealDay(bad), bad).toBe(false);
    }
  });

  it('starts a week on Monday and a month on the 1st', () => {
    expect(bucketStart('2026-12-17', 'day')).toBe('2026-12-17');
    expect(bucketStart('2026-12-17', 'week')).toBe('2026-12-14');
    expect(bucketStart('2026-12-14', 'week')).toBe('2026-12-14');
    expect(bucketStart('2026-12-20', 'week')).toBe('2026-12-14');
    expect(bucketStart('2026-12-21', 'week')).toBe('2026-12-21');
    expect(bucketStart('1970-01-01', 'week')).toBe('1969-12-29');
    expect(bucketStart('2026-12-17', 'month')).toBe('2026-12-01');
    expect(nextBucketStart('2026-12-01', 'month')).toBe('2027-01-01');
    expect(nextBucketStart('2026-02-01', 'month')).toBe('2026-03-01');
    expect(nextBucketStart('2026-12-28', 'week')).toBe('2027-01-04');
  });

  it('counts the points of a range, the cut buckets included', () => {
    expect(countPoints('2026-12-17', '2026-12-17', 'day')).toBe(1);
    expect(countPoints('2026-01-01', '2026-12-31', 'day')).toBe(365);
    expect(countPoints('2026-12-17', '2026-12-17', 'week')).toBe(1);
    expect(countPoints('2026-12-20', '2026-12-21', 'week')).toBe(2);
    expect(countPoints('2026-12-14', '2026-12-20', 'week')).toBe(1);
    expect(countPoints('2026-01-31', '2026-02-01', 'month')).toBe(2);
    expect(countPoints('2026-01-01', '2026-12-31', 'month')).toBe(12);
  });

  it('bounds the points by granularity', () => {
    expect(STATS_BOUNDS).toEqual({ day: 366, week: 156, month: 120 });
  });
});
