import { describe, expect, it } from 'vitest';
import {
  EMPTY_STATE,
  defaultOrder,
  effectiveSort,
  isFiltered,
  parseListState,
  toSearch,
  withChange,
} from './listState.js';

const parse = (query: string) => parseListState(new URLSearchParams(query));

describe('the list state of an address', () => {
  it('round-trips a view, with the API parameter names', () => {
    const query = 'q=docs&clicksOp=gt&clicks=10&sort=clicks&order=asc&page=2&pageSize=50';
    expect(toSearch(parse(query))).toBe(query);
  });

  it('leaves out defaults and empty values', () => {
    const state = parse(
      'q=&field=all&sort=createdAt&order=desc&page=1&pageSize=25&clicksOp=&dateFrom=',
    );
    expect(toSearch(state)).toBe('');
    expect(toSearch(EMPTY_STATE)).toBe('');
  });

  it('keeps an order that differs from the default of its column', () => {
    expect(toSearch(parse('sort=keyword&order=asc'))).toBe('sort=keyword');
    expect(toSearch(parse('sort=keyword&order=desc'))).toBe('sort=keyword&order=desc');
    expect(toSearch(parse('order=asc'))).toBe('order=asc');
    expect(toSearch(parse('sort=clicks&order=desc'))).toBe('sort=clicks');
  });

  it('drops unknown parameters and writes the known ones in a fixed order', () => {
    expect(toSearch(parse('u=https%3A%2F%2Fexample.test%2F&page=3&q=a&junk=1'))).toBe('q=a&page=3');
  });

  it('keeps a value the server will refuse, as typed', () => {
    expect(toSearch(parse('clicksOp=gt&clicks=abc&page=x'))).toBe('clicksOp=gt&clicks=abc&page=x');
  });

  it('carries a search text with a protocol and a plus sign through the address', () => {
    const state = withChange(EMPTY_STATE, { q: 'http://example.test/a b+c' });
    const search = toSearch(state);
    expect(search).toBe('q=http%3A%2F%2Fexample.test%2Fa+b%2Bc');
    expect(parse(search).q).toBe('http://example.test/a b+c');
  });
});

describe('the sort', () => {
  it('defaults to the newest first, and to ascending for text columns', () => {
    expect(effectiveSort(EMPTY_STATE)).toEqual({ sort: 'createdAt', order: 'desc' });
    expect(effectiveSort(parse('sort=title'))).toEqual({ sort: 'title', order: 'asc' });
    expect(effectiveSort(parse('sort=clicks'))).toEqual({ sort: 'clicks', order: 'desc' });
    expect(defaultOrder('keyword')).toBe('asc');
  });
});

describe('a change of the state', () => {
  it('goes back to the first page unless the page itself changes', () => {
    const state = parse('q=a&page=3');
    expect(withChange(state, { sort: 'title' }).page).toBe('');
    expect(withChange(state, { pageSize: '50' }).page).toBe('');
    expect(withChange(state, { page: '4' }).page).toBe('4');
  });
});

describe('isFiltered', () => {
  it('is true for a search or any filter, false for sort and paging alone', () => {
    expect(isFiltered(parse('q=a'))).toBe(true);
    expect(isFiltered(parse('clicksOp=gt&clicks=3'))).toBe(true);
    expect(isFiltered(parse('dateOp=before&dateFrom=2026-01-01'))).toBe(true);
    expect(isFiltered(parse('sort=title&page=2&pageSize=10&field=url'))).toBe(false);
  });
});
