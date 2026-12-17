import { describe, expect, it } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import { parseStatsQuery } from './query.js';

const today = '2026-12-17';

function refusal(raw: Parameters<typeof parseStatsQuery>[0]): { field: string; message: string }[] {
  try {
    parseStatsQuery(raw, { today });
  } catch (error) {
    if (error instanceof ProblemError && error.slug === 'validation') return error.errors ?? [];
    throw error;
  }
  throw new Error('the query was accepted');
}

describe('parseStatsQuery', () => {
  it('defaults to the 30 days that end today, by day', () => {
    expect(parseStatsQuery({}, { today })).toEqual({
      from: '2026-11-18',
      to: '2026-12-17',
      granularity: 'day',
    });
  });

  it('counts the default from a given end date', () => {
    expect(parseStatsQuery({ to: '2026-03-31' }, { today })).toEqual({
      from: '2026-03-02',
      to: '2026-03-31',
      granularity: 'day',
    });
  });

  it('keeps given values', () => {
    expect(
      parseStatsQuery({ from: '2026-01-01', to: '2026-06-30', granularity: 'week' }, { today }),
    ).toEqual({ from: '2026-01-01', to: '2026-06-30', granularity: 'week' });
  });

  it('accepts a single day and today as the end', () => {
    expect(parseStatsQuery({ from: today, to: today }, { today }).from).toBe(today);
  });

  it.each(['2026-02-30', '2026-1-1', '1969-12-31', '', 'yesterday', '-1', '2026-12-17;', '1e3'])(
    'refuses the date %j with the field named',
    (value) => {
      expect(refusal({ from: value })).toEqual([
        { field: 'query.from', message: 'Use a date as YYYY-MM-DD' },
      ]);
      expect(refusal({ to: value })).toEqual([
        { field: 'query.to', message: 'Use a date as YYYY-MM-DD' },
      ]);
    },
  );

  it.each(['hour', 'Day', '', 'days', '1'])('refuses the granularity %j', (value) => {
    expect(refusal({ granularity: value })).toEqual([
      { field: 'query.granularity', message: 'Choose day, week or month' },
    ]);
  });

  it('names every malformed field at once', () => {
    expect(refusal({ from: 'x', to: 'y', granularity: 'z' }).map((e) => e.field)).toEqual([
      'query.from',
      'query.to',
      'query.granularity',
    ]);
  });

  it('refuses an end date after today', () => {
    expect(refusal({ to: '2026-12-18' })).toEqual([
      { field: 'query.to', message: 'The end date cannot be after today' },
    ]);
  });

  it('refuses a start after the end', () => {
    expect(refusal({ from: '2026-12-02', to: '2026-12-01' })).toEqual([
      { field: 'query.to', message: 'The end date is before the start date' },
    ]);
  });

  it('allows 366 days and refuses 367', () => {
    expect(parseStatsQuery({ from: '2025-12-17', to: today }, { today }).from).toBe('2025-12-17');
    expect(refusal({ from: '2025-12-16', to: today })).toEqual([
      {
        field: 'query.from',
        message:
          'Choose a later start date or a coarser granularity: at most 366 days, 156 weeks or 120 months',
      },
    ]);
  });

  it('allows 156 weeks and refuses 157', () => {
    // 2026-12-14 is a Monday; the week of 2023-12-25 is the 156th counted back from it.
    expect(
      parseStatsQuery({ from: '2023-12-31', to: today, granularity: 'week' }, { today }).from,
    ).toBe('2023-12-31');
    expect(refusal({ from: '2023-12-24', to: today, granularity: 'week' })[0]?.field).toBe(
      'query.from',
    );
  });

  it('allows 120 months and refuses 121', () => {
    expect(
      parseStatsQuery({ from: '2017-01-31', to: today, granularity: 'month' }, { today }).from,
    ).toBe('2017-01-31');
    expect(refusal({ from: '2016-12-31', to: today, granularity: 'month' })[0]?.field).toBe(
      'query.from',
    );
  });
});
