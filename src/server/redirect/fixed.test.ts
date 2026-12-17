import { describe, expect, it } from 'vitest';
import { RESERVED_KEYWORDS } from '../../shared/links.js';
import { classify } from './classify.js';
import { ROBOTS_TXT } from './fixed.js';

describe('the robots.txt policy', () => {
  it('allows everything but the two trees, with a trailing slash so keywords like apiary stay open', () => {
    expect(ROBOTS_TXT).toBe('User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n');
  });
});

describe('the reserved words', () => {
  it('lists the paths of the application and the fixed files', () => {
    for (const word of [
      'admin',
      'api',
      'assets',
      'healthz',
      'robots.txt',
      'favicon.ico',
      'setup',
    ]) {
      expect(RESERVED_KEYWORDS).toContain(word);
    }
  });

  it.each(RESERVED_KEYWORDS.flatMap((word) => [word, word.toUpperCase(), `${word}/x`]))(
    'classifies /%s as no lookup',
    (word) => {
      expect(classify(`/${word}`)).toEqual({ kind: 'not-found' });
    },
  );

  it.each(['.env', '.git', '.well-known', '.htaccess', '..'])(
    'classifies the dotted name /%s as no lookup',
    (name) => {
      expect(classify(`/${name}`)).toEqual({ kind: 'not-found' });
    },
  );

  it('still looks up names that only start like a reserved word', () => {
    for (const word of ['apiary', 'administration', 'setups', 'assets2']) {
      expect(classify(`/${word}`)).toEqual({ kind: 'keyword', keyword: word });
    }
  });
});
