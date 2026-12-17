import { describe, expect, it } from 'vitest';
import { buildSeries, figure, splitTop } from './series.js';

const range = (from: string, to: string, granularity: 'day' | 'week' | 'month' = 'day') => ({
  from,
  to,
  granularity,
});

describe('buildSeries', () => {
  it('has one point per day, zeros included', () => {
    const series = buildSeries(
      [
        { day: '2026-12-15', count: 4 },
        { day: '2026-12-17', count: 1 },
      ],
      range('2026-12-14', '2026-12-17'),
    );
    expect(series).toEqual([
      { date: '2026-12-14', count: 0 },
      { date: '2026-12-15', count: 4 },
      { date: '2026-12-16', count: 0 },
      { date: '2026-12-17', count: 1 },
    ]);
  });

  it('returns a single point as one point', () => {
    expect(buildSeries([], range('2026-12-17', '2026-12-17'))).toEqual([
      { date: '2026-12-17', count: 0 },
    ]);
    expect(buildSeries([], range('2026-12-17', '2026-12-17', 'month'))).toEqual([
      { date: '2026-12-17', count: 0 },
    ]);
  });

  it('cuts Monday weeks at both ends of the range', () => {
    // 2026-12-17 is a Thursday: the first bucket is cut to it, the last to the 23rd.
    const series = buildSeries(
      [
        { day: '2026-12-17', count: 1 },
        { day: '2026-12-20', count: 2 },
        { day: '2026-12-21', count: 5 },
        { day: '2026-12-23', count: 1 },
      ],
      range('2026-12-17', '2026-12-23', 'week'),
    );
    expect(series).toEqual([
      { date: '2026-12-17', count: 3 },
      { date: '2026-12-21', count: 6 },
    ]);
  });

  it('cuts months and dates later ones by the 1st', () => {
    const series = buildSeries(
      [
        { day: '2026-01-31', count: 2 },
        { day: '2026-02-01', count: 3 },
        { day: '2026-03-10', count: 4 },
      ],
      range('2026-01-15', '2026-03-20', 'month'),
    );
    expect(series).toEqual([
      { date: '2026-01-15', count: 2 },
      { date: '2026-02-01', count: 3 },
      { date: '2026-03-01', count: 4 },
    ]);
  });

  it('crosses a year end and leaves out rows outside the range', () => {
    const series = buildSeries(
      [
        { day: '2026-12-31', count: 1 },
        { day: '2027-01-01', count: 1 },
        { day: '2027-01-02', count: 9 },
      ],
      range('2026-12-30', '2027-01-01', 'month'),
    );
    expect(series).toEqual([
      { date: '2026-12-30', count: 1 },
      { date: '2027-01-01', count: 1 },
    ]);
  });

  it('shows a range before the link existed as zeros', () => {
    const series = buildSeries([], range('2020-01-01', '2020-01-30'));
    expect(series).toHaveLength(30);
    expect(series.every((point) => point.count === 0)).toBe(true);
  });
});

describe('figure', () => {
  it('rounds the average to two decimals', () => {
    expect(figure(10, 3)).toEqual({ hits: 10, average: 3.33 });
    expect(figure(1, 7)).toEqual({ hits: 1, average: 0.14 });
    expect(figure(0, 24)).toEqual({ hits: 0, average: 0 });
  });

  it('has no average for an age of 0 days', () => {
    expect(figure(5, 0)).toEqual({ hits: 5, average: null });
  });
});

describe('splitTop', () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({ key: `h${i}`, count: 100 - i }));

  it('lists at most 20 and keeps the real sum of the rest', () => {
    const known = rows.reduce((sum, row) => sum + row.count, 0);
    const { items, other } = splitTop(rows, known);
    expect(items).toHaveLength(20);
    expect(other).toBe(80 + 79);
  });

  it('has no rest for few rows or none', () => {
    expect(splitTop(rows.slice(0, 3), 297).other).toBe(0);
    expect(splitTop([], 0)).toEqual({ items: [], other: 0 });
  });
});
