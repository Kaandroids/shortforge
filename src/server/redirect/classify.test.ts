import { describe, expect, it } from 'vitest';
import { classify } from './classify.js';

describe('classify', () => {
  it.each([
    ['/abc', 'abc'],
    ['/abc/', 'abc'],
    ['/abc?utm_source=x', 'abc'],
    ['/abc/?x=1', 'abc'],
    ['/Abc', 'Abc'],
    ['/a_b-C9', 'a_b-C9'],
    [`/${'a'.repeat(100)}`, 'a'.repeat(100)],
    ['/abc?x=%zz', 'abc'],
  ])('reads %s as the keyword %s', (url, keyword) => {
    expect(classify(url)).toEqual({ kind: 'keyword', keyword });
  });

  it.each([
    ['/abc+', 'abc'],
    ['/abc+/', 'abc'],
    ['/abc%2B', 'abc'],
    ['/abc%2b/', 'abc'],
    ['/abc+?x=1', 'abc'],
    ['/Abc+', 'Abc'],
  ])('reads %s as the statistics page of %s', (url, keyword) => {
    expect(classify(url)).toEqual({ kind: 'stats', keyword });
  });

  it.each([
    '/https://example.com/a?b=1',
    '/http://example.com',
    '/HTTP://x',
    '/Https://x',
    '/https:/x',
    '/https://example.com/x+',
    '/https://example.com/x/',
  ])('reads %s as a prefix path', (url) => {
    expect(classify(url)).toEqual({ kind: 'prefix' });
  });

  it('keeps a prefix form whose query string is long and refuses one over 8,192 characters', () => {
    expect(classify(`/https://example.com/?${'x'.repeat(8000)}`)).toEqual({ kind: 'prefix' });
    expect(classify(`/https://example.com/?${'x'.repeat(8200)}`)).toEqual({ kind: 'not-found' });
  });

  it.each([
    '/',
    '',
    '/Admin',
    '/admin',
    '/API/x',
    '/api',
    '/assets/x',
    '/healthz/x',
    '/setup',
    '/robots.txt',
    '/favicon.ico',
    '/.env',
    '/abc+all',
    '/abc%2Ball',
    '/+',
    '/%2B',
    '/admin+',
    '/Api%2b/',
    '/abc++',
    '/abc+/x',
    '/https:',
    '/https:x',
    '/ftp://example.com',
    '/abc//',
    '/abc/def',
    '/mailto:a@b.c',
    '/a%20b',
    '/a b',
    '/%61bc',
    '/abc%',
    '/ä',
    `/${'a'.repeat(101)}`,
    `/${'a'.repeat(8200)}`,
    '*',
    'abc',
  ])('gives no lookup for %s', (url) => {
    expect(classify(url)).toEqual({ kind: 'not-found' });
  });

  it('refuses a raw URL over 8,192 characters even when its path is a keyword', () => {
    expect(classify(`/abc?${'x'.repeat(8200)}`)).toEqual({ kind: 'not-found' });
    expect(classify(`/abc?${'x'.repeat(8000)}`)).toEqual({ kind: 'keyword', keyword: 'abc' });
  });
});
