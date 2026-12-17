import { describe, expect, it } from 'vitest';
import type { StatsSummary } from '../../shared/stats.js';
import {
  allowedGranularities,
  autoPreset,
  autoPresetAfter12m,
  presetRange,
  resolveRange,
} from './ranges.js';

const today = '2026-12-14';

describe('presetRange', () => {
  it('has no request for the last 24 hours: the hourly figures come with every answer', () => {
    expect(presetRange('24h', today, '2026-01-01')).toBeUndefined();
  });

  it('starts 7 days at today minus 6 and 30 days at today minus 29, by day', () => {
    expect(presetRange('7d', today, '2020-01-01')).toEqual({
      from: '2026-12-08',
      granularity: 'day',
      capped: false,
    });
    expect(presetRange('30d', today, '2020-01-01')).toEqual({
      from: '2026-11-15',
      granularity: 'day',
      capped: false,
    });
  });

  it('starts 12 months on the 1st of the month 11 months back, by month', () => {
    expect(presetRange('12m', today, '2020-01-01')).toEqual({
      from: '2026-01-01',
      granularity: 'month',
      capped: false,
    });
    expect(presetRange('12m', '2026-03-05', '2020-01-01')?.from).toBe('2025-04-01');
  });

  it('starts all time on the creation day, by day up to 366 days', () => {
    expect(presetRange('all', today, '2026-12-14')).toEqual({
      from: '2026-12-14',
      granularity: 'day',
      capped: false,
    });
    expect(presetRange('all', today, '2025-12-14')?.granularity).toBe('day');
  });

  it('steps all time to weeks at 367 days and to months beyond 156 weeks', () => {
    expect(presetRange('all', today, '2025-12-13')?.granularity).toBe('week');
    expect(presetRange('all', today, '2024-01-01')?.granularity).toBe('week');
    expect(presetRange('all', today, '2020-01-01')).toEqual({
      from: '2020-01-01',
      granularity: 'month',
      capped: false,
    });
  });

  it('caps all time at 120 months and says so', () => {
    expect(presetRange('all', today, '2017-01-15')).toEqual({
      from: '2017-01-15',
      granularity: 'month',
      capped: false,
    });
    expect(presetRange('all', today, '2016-12-31')).toEqual({
      from: '2017-01-01',
      granularity: 'month',
      capped: true,
    });
    expect(presetRange('all', today, '2001-05-05')?.capped).toBe(true);
  });

  it('treats a creation day after today as today', () => {
    expect(presetRange('all', today, '2026-12-15')?.from).toBe(today);
  });
});

describe('allowedGranularities', () => {
  it('disables a granularity whose points exceed its bound', () => {
    expect(allowedGranularities('2025-12-14', today)).toEqual(['day', 'week', 'month']);
    expect(allowedGranularities('2025-12-13', today)).toEqual(['week', 'month']);
    expect(allowedGranularities('2020-01-01', today)).toEqual(['month']);
    expect(allowedGranularities('2026-12-08', today)).toEqual(['day', 'week', 'month']);
  });
});

describe('resolveRange', () => {
  it('leaves the default 30 days by day to the server: the same call as the first', () => {
    expect(resolveRange('30d', undefined, today, '2020-01-01').search).toBe('');
    expect(resolveRange('30d', 'day', today, '2020-01-01').search).toBe('');
  });

  it('sends the first day and the granularity, never an end date', () => {
    expect(resolveRange('7d', undefined, today, '2020-01-01').search).toBe(
      'from=2026-12-08&granularity=day',
    );
    expect(resolveRange('30d', 'week', today, '2020-01-01').search).toBe(
      'from=2026-11-15&granularity=week',
    );
    expect(resolveRange('12m', undefined, today, '2020-01-01').search).toBe(
      'from=2026-01-01&granularity=month',
    );
  });

  it('falls back to the preset granularity when the wanted one is disabled', () => {
    expect(resolveRange('all', 'day', today, '2020-01-01')).toMatchObject({
      granularity: 'month',
      search: 'from=2020-01-01&granularity=month',
    });
  });

  it('makes no call for the last 24 hours', () => {
    expect(resolveRange('24h', 'week', today, '2020-01-01')).toEqual({
      preset: '24h',
      granularity: 'day',
      search: '',
      capped: false,
    });
  });
});

function summary(hits: { h24?: number; d7?: number; d30?: number; all?: number }): StatsSummary {
  const figure = (n = 0) => ({ hits: n, average: null });
  return {
    ranges: {
      '24h': figure(hits.h24),
      '7d': figure(hits.d7),
      '30d': figure(hits.d30),
      all: figure(hits.all),
    },
    createdAt: null,
    bestDay: null,
  };
}

describe('autoPreset', () => {
  it('opens on the shortest range with clicks', () => {
    expect(autoPreset(summary({ h24: 1, d7: 1, d30: 1, all: 1 }))).toBe('24h');
    expect(autoPreset(summary({ d7: 2, d30: 2, all: 2 }))).toBe('7d');
    expect(autoPreset(summary({ d30: 2, all: 5 }))).toBe('30d');
  });

  it('needs the 12-month answer when only older clicks exist', () => {
    expect(autoPreset(summary({ all: 9 }))).toBe('check-12m');
    expect(autoPresetAfter12m(3)).toBe('12m');
    expect(autoPresetAfter12m(0)).toBe('all');
  });

  it('opens on 30 days when there are no clicks', () => {
    expect(autoPreset(summary({}))).toBe('30d');
  });
});
