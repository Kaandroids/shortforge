import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  listResponseSchema,
  pageInfo,
  pagedQuerySchema,
  pagedResponseSchema,
} from './pagination.js';

describe('pagedQuerySchema', () => {
  it('defaults to page 1 and page size 25', () => {
    expect(pagedQuerySchema.parse({})).toEqual({ page: 1, pageSize: 25 });
  });

  it('converts digits and accepts the bounds', () => {
    expect(pagedQuerySchema.parse({ page: '3', pageSize: '100' })).toEqual({
      page: 3,
      pageSize: 100,
    });
    expect(pagedQuerySchema.parse({ pageSize: '1' }).pageSize).toBe(1);
  });

  it.each([
    { page: '0' },
    { pageSize: '0' },
    { pageSize: '101' },
    { page: '1.5' },
    { page: '1e2' },
    { page: '+1' },
    { page: ' 1' },
    { page: '0x10' },
    { page: 'abc' },
    { page: '' },
    { pageSize: '' },
    { page: '1234567890' },
    { sort: 'random' },
  ])('refuses %j', (query) => {
    expect(pagedQuerySchema.safeParse(query).success).toBe(false);
  });

  it('stays strict when extended', () => {
    const extended = pagedQuerySchema.extend({ keyword: z.string().optional() });
    expect(extended.parse({ keyword: 'a' })).toEqual({ page: 1, pageSize: 25, keyword: 'a' });
    expect(extended.safeParse({ other: 'a' }).success).toBe(false);
  });
});

describe('pageInfo', () => {
  it('gives zero pages for no items', () => {
    expect(pageInfo(1, 25, 0)).toEqual({ page: 1, pageSize: 25, totalItems: 0, totalPages: 0 });
  });

  it('rounds the page count up', () => {
    expect(pageInfo(1, 25, 26).totalPages).toBe(2);
    expect(pageInfo(1, 25, 25).totalPages).toBe(1);
  });
});

describe('response schemas', () => {
  it('pagedResponseSchema adds the extra fields', () => {
    const schema = pagedResponseSchema(z.string(), { note: z.string() });
    const value = { items: ['a'], ...pageInfo(1, 25, 1), note: 'n' };
    expect(schema.parse(value)).toEqual(value);
    expect(schema.safeParse({ items: ['a'] }).success).toBe(false);
  });

  it('listResponseSchema holds only items', () => {
    expect(listResponseSchema(z.number()).parse({ items: [1] })).toEqual({ items: [1] });
  });
});
