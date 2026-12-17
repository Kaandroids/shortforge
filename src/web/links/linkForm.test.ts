import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.js';
import {
  checkTypedUrl,
  createBody,
  editBody,
  mapFieldErrors,
  retryText,
  withScheme,
} from './linkForm.js';

const own = 'http://localhost:3000';

describe('withScheme', () => {
  it('adds https:// only when no scheme is typed', () => {
    expect(withScheme('example.com/a')).toBe('https://example.com/a');
    expect(withScheme('  example.com ')).toBe('https://example.com');
    expect(withScheme('http://example.com')).toBe('http://example.com');
    expect(withScheme('HTTPS://example.com')).toBe('HTTPS://example.com');
    expect(withScheme('ftp://example.com')).toBe('ftp://example.com');
    expect(withScheme('mailto:x@example.test')).toBe('mailto:x@example.test');
    expect(withScheme('javascript:alert(1)')).toBe('javascript:alert(1)');
  });

  it('reads a host with a port as a host, not as a scheme', () => {
    expect(withScheme('example.test:8080/x')).toBe('https://example.test:8080/x');
    expect(withScheme('localhost:3000/x')).toBe('https://localhost:3000/x');
    expect(withScheme('a.b://x')).toBe('a.b://x');
    expect(withScheme('')).toBe('');
  });
});

describe('checkTypedUrl', () => {
  it('refuses an empty URL and an invalid one, and accepts a scheme-less one', () => {
    expect(checkTypedUrl('  ', own)).toEqual({ ok: false, message: 'Enter the long URL' });
    expect(checkTypedUrl('ftp://example.com', own).ok).toBe(false);
    expect(checkTypedUrl('localhost:3000/x', own).ok).toBe(false);
    expect(checkTypedUrl('example.test/a', own)).toEqual({
      ok: true,
      url: 'https://example.test/a',
    });
  });
});

describe('createBody', () => {
  it('leaves out an empty keyword and an empty title', () => {
    expect(createBody({ url: 'https://a.test', keyword: '', title: '  ' })).toEqual({
      url: 'https://a.test',
    });
    expect(createBody({ url: 'https://a.test', keyword: 'k', title: 'T' })).toEqual({
      url: 'https://a.test',
      keyword: 'k',
      title: 'T',
    });
  });
});

describe('editBody', () => {
  const link = { url: 'https://a.test', keyword: 'k', title: 'T' as string | null };
  it('sends only what changed; nothing changed gives {}', () => {
    expect(editBody(link, { url: 'https://a.test', keyword: 'k', title: 'T' })).toEqual({});
    expect(editBody(link, { url: 'https://b.test', keyword: 'k', title: 'T' })).toEqual({
      url: 'https://b.test',
    });
    expect(editBody(link, { url: 'https://a.test', keyword: 'z', title: 'U' })).toEqual({
      keyword: 'z',
      title: 'U',
    });
  });
  it('sends an emptied title as null, and leaves a missing title alone', () => {
    expect(editBody(link, { url: 'https://a.test', keyword: 'k', title: '' })).toEqual({
      title: null,
    });
    expect(
      editBody({ ...link, title: null }, { url: 'https://a.test', keyword: 'k', title: '' }),
    ).toEqual({});
  });
});

function error(status: number, errors: { field: string; message: string }[]) {
  return new ApiError({ status, slug: 'conflict', title: 'x', detail: 'y', errors });
}

describe('mapFieldErrors', () => {
  it('maps 409 and 400 field errors, with or without the body prefix', () => {
    expect(mapFieldErrors(error(409, [{ field: 'keyword', message: 'taken' }]))).toEqual({
      keyword: 'taken',
    });
    expect(mapFieldErrors(error(400, [{ field: 'body.url', message: 'bad' }]))).toEqual({
      url: 'bad',
    });
    expect(mapFieldErrors(error(400, [{ field: 'body.other', message: 'x' }]))).toEqual({});
    expect(mapFieldErrors(error(500, [{ field: 'keyword', message: 'x' }]))).toEqual({});
  });
});

describe('retryText', () => {
  it('names the minutes', () => {
    expect(retryText(20)).toBe('Too many links created. Try again in 1 minute.');
    expect(retryText(150)).toBe('Too many links created. Try again in 3 minutes.');
  });
});
