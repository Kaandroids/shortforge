import { describe, expect, it } from 'vitest';
import type { ListQueryInput } from '../../shared/links.js';
import { ProblemError } from '../../shared/problem.js';
import { mergeWildcards, parseListQuery, searchPattern } from './list.js';

const parse = (input: Partial<ListQueryInput> = {}) =>
  parseListQuery({ page: 1, pageSize: 25, ...input });

function refusal(input: Partial<ListQueryInput>): Record<string, string> {
  try {
    parse(input);
  } catch (error) {
    if (error instanceof ProblemError) {
      expect(error.status).toBe(400);
      return Object.fromEntries((error.errors ?? []).map((e) => [e.field, e.message]));
    }
    throw error;
  }
  throw new Error('the query was accepted');
}

describe('searchPattern', () => {
  it('escapes % and _ and turns * into a wildcard', () => {
    expect(searchPattern('50%_off*')).toBe('%50\\%\\_off%%');
  });
  it('escapes the backslash itself', () => {
    expect(searchPattern('a\\b')).toBe('%a\\\\b%');
  });
  it('keeps & and a protocol as typed', () => {
    expect(searchPattern('a&b')).toBe('%a&b%');
    expect(searchPattern('http://x')).toBe('%http://x%');
  });
  it('merges runs of *', () => {
    expect(mergeWildcards('a***b**c')).toBe('a*b*c');
    expect(searchPattern('a***b')).toBe('%a%b%');
  });
});

describe('parseListQuery', () => {
  it('defaults to all fields, newest first, no filters', () => {
    expect(parse()).toEqual({
      q: undefined,
      field: 'all',
      clicks: undefined,
      dates: undefined,
      sort: 'createdAt',
      order: 'desc',
      page: 1,
      pageSize: 25,
    });
  });

  it('treats empty values as not given', () => {
    const query = parse({
      q: '',
      field: '',
      clicksOp: '',
      clicks: '',
      dateOp: '',
      dateFrom: '',
      dateTo: '',
      sort: '',
      order: '',
    });
    expect(query.q).toBeUndefined();
    expect(query.clicks).toBeUndefined();
    expect(query.dates).toBeUndefined();
    expect(query.sort).toBe('createdAt');
  });

  it('does not trim the search text', () => {
    expect(parse({ q: ' a ' }).q).toBe(' a ');
  });

  it('orders ascending by default for the text columns and descending for dates and clicks', () => {
    expect(parse({ sort: 'keyword' }).order).toBe('asc');
    expect(parse({ sort: 'url' }).order).toBe('asc');
    expect(parse({ sort: 'title' }).order).toBe('asc');
    expect(parse({ sort: 'clicks' }).order).toBe('desc');
    expect(parse({ sort: 'keyword', order: 'desc' }).order).toBe('desc');
  });

  it.each(['sort', 'order', 'field', 'clicksOp', 'dateOp'] as const)(
    'refuses an unknown %s',
    (name) => {
      const input: Partial<ListQueryInput> = { [name]: 'bogus' };
      if (name === 'dateOp') input.dateFrom = '2026-01-01';
      if (name === 'clicksOp') input.clicks = '1';
      expect(Object.keys(refusal(input))).toContain(`query.${name}`);
    },
  );

  describe('search', () => {
    it('allows 10 wildcards and refuses 11', () => {
      expect(parse({ q: '*'.repeat(5) + 'a' + '*a'.repeat(9) }).q).toBeDefined();
      expect(refusal({ q: 'a*'.repeat(11) })).toEqual({ 'query.q': 'Use at most 10 wildcards' });
    });
    it('counts a run of wildcards as one', () => {
      expect(parse({ q: 'a***b' + '*b'.repeat(9) }).q).toBeDefined();
    });
  });

  describe('clicks', () => {
    it('accepts 0 and a whole number with either operator', () => {
      expect(parse({ clicksOp: 'gt', clicks: '0' }).clicks).toEqual({ op: 'gt', value: 0 });
      expect(parse({ clicksOp: 'lt', clicks: '999999999' }).clicks).toEqual({
        op: 'lt',
        value: 999999999,
      });
    });
    it.each(['abc', '-1', '1.5', '1e2', '+1', ' 1', '1000000000', '0x10'])(
      'refuses %j',
      (clicks) => {
        expect(refusal({ clicksOp: 'gt', clicks })).toEqual({
          'query.clicks': 'Use a whole number of 0 or more',
        });
      },
    );
    it('turns the filter off for an operator without a number', () => {
      expect(parse({ clicksOp: 'gt' }).clicks).toBeUndefined();
    });
    it('asks for the operator when only a number is given', () => {
      expect(refusal({ clicks: '3' })).toEqual({
        'query.clicksOp': 'Choose more than or fewer than',
      });
    });
  });

  describe('dates', () => {
    it('accepts before, after and between', () => {
      expect(parse({ dateOp: 'before', dateFrom: '2026-02-28' }).dates).toEqual({
        op: 'before',
        from: '2026-02-28',
        to: undefined,
      });
      expect(parse({ dateOp: 'after', dateFrom: '2024-02-29' }).dates?.op).toBe('after');
      expect(
        parse({ dateOp: 'between', dateFrom: '2026-01-01', dateTo: '2026-01-01' }).dates,
      ).toEqual({ op: 'between', from: '2026-01-01', to: '2026-01-01' });
    });
    it.each(['2026-02-30', '2026-13-01', '2026-1-1', '26-01-01', '2026/01/01', 'x', '1969-12-31'])(
      'refuses the date %j',
      (dateFrom) => {
        expect(refusal({ dateOp: 'after', dateFrom })).toEqual({
          'query.dateFrom': 'Use a date as YYYY-MM-DD',
        });
      },
    );
    it('refuses 2025-02-29 and accepts 9999-12-31', () => {
      expect(Object.keys(refusal({ dateOp: 'after', dateFrom: '2025-02-29' }))).toEqual([
        'query.dateFrom',
      ]);
      expect(parse({ dateOp: 'after', dateFrom: '9999-12-31' }).dates).toBeDefined();
    });
    it('names the missing date', () => {
      expect(refusal({ dateOp: 'before' })).toEqual({ 'query.dateFrom': 'Give the date' });
      expect(refusal({ dateOp: 'between', dateFrom: '2026-01-01' })).toEqual({
        'query.dateTo': 'Give the date',
      });
      expect(refusal({ dateOp: 'between', dateTo: '2026-01-01' })).toEqual({
        'query.dateFrom': 'Give the date',
      });
    });
    it('asks for the operator when a date is given without one', () => {
      expect(refusal({ dateFrom: '2026-01-01' })).toEqual({
        'query.dateOp': 'Choose before, after or between',
      });
    });
    it('refuses an end before the start', () => {
      expect(refusal({ dateOp: 'between', dateFrom: '2026-01-02', dateTo: '2026-01-01' })).toEqual({
        'query.dateTo': 'The end date is before the start date',
      });
    });
    it('reports several fields together', () => {
      const errors = refusal({ clicksOp: 'gt', clicks: 'abc', dateOp: 'before' });
      expect(Object.keys(errors).sort()).toEqual(['query.clicks', 'query.dateFrom']);
    });
  });
});
