import { describe, expect, it } from 'vitest';
import { dayOf } from '../../shared/days.js';
import {
  baseClicks,
  chooseCountry,
  cutTitle,
  isEventClick,
  parseYourlsTime,
  printable,
  referrerOf,
  retentionCutoff,
  safeCode,
  SKIP_REASONS,
  skipReasonOf,
} from './mapping.js';

describe('printable', () => {
  it('keeps letters, digits, underscore, hyphen and dot', () => {
    expect(printable('Alice_b-9.x', 64)).toBe('Alice_b-9.x');
  });

  it('writes an escape sequence and other control characters as \\u{hex}', () => {
    expect(printable('\u001b[31mred\u001b[0m', 64)).toBe('\\u{1b}\\u{5b}31mred\\u{1b}\\u{5b}0m');
    expect(printable('a\nb‮c d', 64)).toBe('a\\u{a}b\\u{202e}c\\u{20}d');
    expect(printable('\u{1f600}', 64)).toBe('\\u{1f600}');
  });

  it('cuts the result to the maximum', () => {
    expect(printable('abcdef', 3)).toBe('abc');
    // A whole escape (`\\u{1b}` is 6 characters) or nothing of it.
    expect(printable('\u001b\u001b\u001b', 8)).toBe('\\u{1b}');
    expect(printable('a\u001b', 4)).toBe('a');
    expect(printable('a\u001b', 7)).toBe('a\\u{1b}');
  });
});

describe('safeCode', () => {
  it('answers a short upper-case code unchanged', () => {
    expect(safeCode('ER_ACCESS_DENIED_ERROR')).toBe('ER_ACCESS_DENIED_ERROR');
    expect(safeCode('ECONNREFUSED')).toBe('ECONNREFUSED');
  });

  it.each(['ER_X; rm', '', 'lower', 'A'.repeat(65), 42, undefined, null])(
    'answers unknown for %j',
    (value) => {
      expect(safeCode(value)).toBe('unknown');
    },
  );
});

describe('baseClicks', () => {
  it('is the counter minus the log rows, never below 0', () => {
    expect(baseClicks(10, 7)).toBe(3);
    expect(baseClicks(7, 7)).toBe(0);
    expect(baseClicks(3, 5)).toBe(0);
    expect(baseClicks(0, 0)).toBe(0);
  });
});

describe('cutTitle', () => {
  it('answers null for none and for an empty title', () => {
    expect(cutTitle(null)).toBeNull();
    expect(cutTitle('')).toBeNull();
  });

  it('keeps 999 and 1,000 code points and cuts 1,001 to 1,000', () => {
    expect(cutTitle('a'.repeat(999))).toBe('a'.repeat(999));
    expect(cutTitle('a'.repeat(1000))).toBe('a'.repeat(1000));
    expect(cutTitle('a'.repeat(1001))).toBe('a'.repeat(1000));
  });

  it('counts code points and never cuts a surrogate pair in half', () => {
    const pairs = '\u{1f600}'.repeat(1000);
    expect(cutTitle(pairs)).toBe(pairs);
    expect(cutTitle(`${pairs}\u{1f600}`)).toBe(pairs);
    expect(cutTitle(`${'a'.repeat(999)}\u{1f600}\u{1f600}`)).toBe(`${'a'.repeat(999)}\u{1f600}`);
  });
});

describe('parseYourlsTime', () => {
  it('reads the text as UTC', () => {
    expect(parseYourlsTime('2026-01-01 12:30:45').toISOString()).toBe('2026-01-01T12:30:45.000Z');
    expect(parseYourlsTime('1969-12-31 23:59:59').toISOString()).toBe('1969-12-31T23:59:59.000Z');
    expect(parseYourlsTime('2020-02-29 00:00:00').toISOString()).toBe('2020-02-29T00:00:00.000Z');
  });

  it.each(['0000-00-00 00:00:00', '', 'garbage', '2026-02-30 10:00:00', '2026-13-01 00:00:00'])(
    'gives 1970-01-01T00:00:00Z for %j, every time',
    (text) => {
      expect(parseYourlsTime(text).toISOString()).toBe('1970-01-01T00:00:00.000Z');
    },
  );
});

describe('skipReasonOf', () => {
  it.each([
    ['existing', 'url_duplicate'],
    ['url_scheme', 'url_scheme'],
    ['url_invalid', 'url_invalid'],
    ['url_too_long', 'url_too_long'],
    ['short_url_loop', 'short_url_loop'],
    ['keyword_invalid', 'keyword_invalid'],
    ['keyword_reserved', 'keyword_reserved'],
    ['keyword_taken', 'keyword_taken'],
  ])('maps %s to %s', (answer, reason) => {
    expect(skipReasonOf(answer)).toBe(reason);
  });

  it.each(['title_too_long', 'url_taken', 'already_imported', 'created', ''])(
    'maps %j to nothing: an unexpected error',
    (answer) => {
      expect(skipReasonOf(answer)).toBeUndefined();
    },
  );

  it('lists every reason of the report in order', () => {
    expect(SKIP_REASONS).toEqual([
      'already_imported',
      'url_scheme',
      'url_invalid',
      'url_too_long',
      'short_url_loop',
      'keyword_invalid',
      'keyword_reserved',
      'keyword_taken',
      'url_duplicate',
    ]);
  });
});

describe('chooseCountry', () => {
  it.each([
    ['DE', 'GB', 'DE'],
    ['DE', null, 'DE'],
    ['de', 'GB', 'DE'],
    ['fr', null, 'FR'],
  ])('keeps the stored two-letter code %j (derived %j) as %j', (stored, derived, expected) => {
    expect(chooseCountry(stored, derived)).toBe(expected);
  });

  it.each([
    // Empty, a placeholder of a region or of an unknown place, not letters.
    ['', 'GB', 'GB'],
    ['', null, null],
    ['EU', 'JP', 'JP'],
    ['eu', null, null],
    ['AP', 'GB', 'GB'],
    ['XX', 'GB', 'GB'],
    ['ZZ', null, null],
    ['1A', 'GB', 'GB'],
    ['D', 'GB', 'GB'],
    // ß upper-cases to SS: it is refused before upper-casing.
    ['ß', 'GB', 'GB'],
    ['ß', null, null],
    ['ßa', null, null],
  ])(
    'takes the derived country for the stored %j (derived %j): %j',
    (stored, derived, expected) => {
      expect(chooseCountry(stored, derived)).toBe(expected);
    },
  );
});

describe('referrerOf', () => {
  it.each(['direct', 'DIRECT', 'Direct', '', '  '])('gives no referrer for %j', (stored) => {
    expect(referrerOf(stored)).toBeUndefined();
  });

  it('passes any other value on, so that stats keeps only its host', () => {
    expect(referrerOf('https://news.example.test/a?b=1')).toBe('https://news.example.test/a?b=1');
    expect(referrerOf('directory')).toBe('directory');
  });
});

describe('retentionCutoff and isEventClick', () => {
  const startedAt = new Date('2026-12-17T12:00:00Z');

  it('puts the cut-off whole days of 24 hours before the start', () => {
    expect(retentionCutoff(startedAt, 180)?.toISOString()).toBe('2026-06-20T12:00:00.000Z');
    expect(retentionCutoff(startedAt, 1)?.toISOString()).toBe('2026-12-16T12:00:00.000Z');
  });

  it('makes a click at or after the cut-off an event and an older one a daily count', () => {
    const cutoff = retentionCutoff(startedAt, 180);
    expect(isEventClick(new Date('2026-06-20T12:00:00Z'), cutoff)).toBe(true);
    expect(isEventClick(new Date('2026-12-30T00:00:00Z'), cutoff)).toBe(true);
    expect(isEventClick(new Date('2026-06-20T11:59:59Z'), cutoff)).toBe(false);
  });

  it('has no cut-off with retention 0: every click is an event', () => {
    expect(retentionCutoff(startedAt, 0)).toBeUndefined();
    expect(isEventClick(new Date(0), undefined)).toBe(true);
  });
});

describe('the day of an imported click', () => {
  // YOURLS times are UTC; the day is cut in SITE_TIMEZONE.
  it.each([
    ['Europe/Berlin', '2026-01-01 22:59:59', '2026-01-01'],
    ['Europe/Berlin', '2026-01-01 23:00:00', '2026-01-02'],
    ['Europe/Berlin', '2026-06-30 21:59:59', '2026-06-30'],
    ['Europe/Berlin', '2026-06-30 22:00:00', '2026-07-01'],
    ['UTC', '2026-01-05 23:59:59', '2026-01-05'],
    ['UTC', '2026-01-06 00:00:00', '2026-01-06'],
    ['America/New_York', '2026-01-05 04:59:59', '2026-01-04'],
    ['America/New_York', '2026-01-05 05:00:00', '2026-01-05'],
    ['Asia/Tokyo', '2026-01-05 14:59:59', '2026-01-05'],
    ['Asia/Tokyo', '2026-01-05 15:00:00', '2026-01-06'],
  ])('in %s, %s UTC is on %s', (zone, time, day) => {
    expect(dayOf(parseYourlsTime(time), zone)).toBe(day);
  });
});
