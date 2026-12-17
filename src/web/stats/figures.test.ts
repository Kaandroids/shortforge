import { describe, expect, it } from 'vitest';
import { bestPointIndex, trafficView, type TrafficFigures } from './figures.js';

const range = { from: '2026-11-15', to: '2026-12-14' };

describe('bestPointIndex', () => {
  const days = Array.from({ length: 4 }, (_, i) => ({ date: `2026-12-0${i + 1}` }));

  it('finds the day itself with day buckets', () => {
    expect(bestPointIndex(days, '2026-12-03', range)).toBe(2);
  });

  it('finds the bucket that holds the day with coarser buckets, also the one cut at the start', () => {
    const weeks = [{ date: '2026-11-15' }, { date: '2026-11-16' }, { date: '2026-11-23' }];
    expect(bestPointIndex(weeks, '2026-11-26', range)).toBe(2);
    expect(bestPointIndex(weeks, '2026-11-15', range)).toBe(0);
    expect(bestPointIndex(weeks, '2026-11-20', range)).toBe(1);
  });

  it('finds nothing without a best day or outside the range', () => {
    expect(bestPointIndex(days, undefined, range)).toBe(-1);
    expect(bestPointIndex(days, '2026-11-01', range)).toBe(-1);
    expect(bestPointIndex(days, '2026-12-20', range)).toBe(-1);
  });
});

describe('trafficView', () => {
  const data: TrafficFigures = {
    range: { from: '2026-12-01', to: '2026-12-03', granularity: 'day' },
    series: [
      { date: '2026-12-01', count: 1 },
      { date: '2026-12-02', count: 9 },
      { date: '2026-12-03', count: 2 },
    ],
    last24Hours: [],
    timezone: 'Europe/Berlin',
    summary: {
      ranges: {
        '24h': { hits: 0, average: null },
        '7d': { hits: 0, average: null },
        '30d': { hits: 0, average: null },
        all: { hits: 0, average: null },
      },
      createdAt: null,
      bestDay: { date: '2026-12-02', count: 9 },
    },
  };

  it('badges the best day only when asked to', () => {
    expect(trafficView(data, false, true).points.map((p) => p.badge)).toEqual([
      undefined,
      'best day Dec 2, 2026',
      undefined,
    ]);
    expect(trafficView(data, false).points.every((p) => p.best === undefined)).toBe(true);
  });

  it('names the chart by its granularity and range', () => {
    const view = trafficView(data, false);
    expect(view.name).toBe('Clicks per day, Dec 1, 2026 to Dec 3, 2026');
    expect(view.columnLabel).toBe('Day');
  });
});
