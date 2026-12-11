import { describe, expect, it } from 'vitest';
import { createRouteIndex, patternOf } from './not-found.js';

describe('patternOf', () => {
  it('matches a parameter segment but not a longer path', () => {
    const pattern = patternOf('/api/v1/things/:id');
    expect(pattern.test('/api/v1/things/42')).toBe(true);
    expect(pattern.test('/api/v1/things/42/x')).toBe(false);
    expect(pattern.test('/api/v1/things/')).toBe(false);
  });

  it('treats a dot as a literal character', () => {
    const pattern = patternOf('/api/v1/openapi.json');
    expect(pattern.test('/api/v1/openapi.json')).toBe(true);
    expect(pattern.test('/api/v1/openapiXjson')).toBe(false);
  });

  it('escapes every other regular-expression character of a literal part', () => {
    const pattern = patternOf('/api/v1/a+b(c)[d]{e}|f^g$h?i');
    expect(pattern.test('/api/v1/a+b(c)[d]{e}|f^g$h?i')).toBe(true);
    expect(pattern.test('/api/v1/aab(c)[d]{e}|f^g$h?i')).toBe(false);
  });

  it('lets a trailing star match the rest of the path', () => {
    const pattern = patternOf('/api/v1/files/*');
    expect(pattern.test('/api/v1/files/a/b')).toBe(true);
    expect(pattern.test('/api/v1/other/a')).toBe(false);
  });
});

describe('route index', () => {
  it('collects the methods of every pattern that matches the path, sorted by the caller', () => {
    const index = createRouteIndex();
    index.record({ method: 'GET', url: '/api/v1/things/:id' });
    index.record({ method: ['PUT', 'DELETE'], url: '/api/v1/things/:id' });
    index.record({ method: 'POST', url: '/api/v1/things' });
    expect(index.allowedMethods('/api/v1/things/1').sort()).toEqual(['DELETE', 'GET', 'PUT']);
    expect(index.allowedMethods('/api/v1/things')).toEqual(['POST']);
    expect(index.allowedMethods('/api/v1/nothing')).toEqual([]);
  });
});
