import { describe, expect, it } from 'vitest';
import { safeNext } from './next.js';

describe('safeNext', () => {
  it.each([
    ['/users', '/users'],
    ['/users?page=2&sort=a', '/users?page=2&sort=a'],
    ['/links/12#top', '/links/12#top'],
    ['/a%20b', '/a%20b'],
    ['/new?url=https%3A%2F%2Fx', '/new?url=https%3A%2F%2Fx'],
    ['/', '/'],
  ])('keeps %s', (next, expected) => {
    expect(safeNext(next)).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
    ['a relative path', 'users'],
    ['a scheme-relative address', '//evil.example/x'],
    ['a slash and backslash', '/\\evil.example'],
    ['a backslash anywhere', '/a\\b'],
    ['a double slash inside', '/a//b'],
    ['an https address', 'https://evil.example'],
    ['a scheme without slashes', 'https:evil.example'],
    ['a javascript address', 'javascript:alert(1)'],
    ['an encoded line feed', '/a%0Ab'],
    ['an encoded delete character', '/a%7Fb'],
    ['an encoded null', '/a%00b'],
    ['a tab', '/a\tb'],
    ['a line feed', '/a\nb'],
    ['a carriage return', '/a\rb'],
    ['a delete character', '/a\u007Fb'],
    ['a null character', '/a\u0000b'],
    ['an escape in the query', '/a?x=\u001Bb'],
    ['an undecodable sequence', '/a%E0%A4%A'],
    ['the login route', '/login'],
    ['the login route with a query', '/login?next=/users'],
    ['below the login route', '/login/x'],
    ['the login route in capitals', '/LOGIN'],
    ['below the login route in mixed case', '/Login/x?y=1'],
    ['the setup route in capitals', '/Setup'],
    ['the setup route', '/setup'],
    ['the setup route with a fragment', '/setup#a'],
  ])('answers the start page for %s', (_name, next) => {
    expect(safeNext(next)).toBe('/');
  });

  it('does not refuse routes that only start like the login route', () => {
    expect(safeNext('/loginx')).toBe('/loginx');
    expect(safeNext('/setups')).toBe('/setups');
  });
});
