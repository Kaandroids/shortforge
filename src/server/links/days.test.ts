import { describe, expect, it } from 'vitest';
import { dayStart, nextDayStart } from './days.js';

const iso = (date: Date) => date.toISOString();

describe('dayStart', () => {
  it('is midnight UTC in UTC', () => {
    expect(iso(dayStart('2026-07-01', 'UTC'))).toBe('2026-07-01T00:00:00.000Z');
  });

  describe('Europe/Berlin', () => {
    const zone = 'Europe/Berlin';

    it('starts a winter day an hour before midnight UTC', () => {
      expect(iso(dayStart('2026-01-15', zone))).toBe('2026-01-14T23:00:00.000Z');
    });

    it('starts a summer day two hours before midnight UTC', () => {
      expect(iso(dayStart('2026-07-15', zone))).toBe('2026-07-14T22:00:00.000Z');
    });

    it('settles the day the clocks go forward (23 hours long)', () => {
      expect(iso(dayStart('2026-03-29', zone))).toBe('2026-03-28T23:00:00.000Z');
      expect(iso(dayStart('2026-03-30', zone))).toBe('2026-03-29T22:00:00.000Z');
      expect(iso(nextDayStart('2026-03-29', zone))).toBe('2026-03-29T22:00:00.000Z');
    });

    it('settles the day the clocks go back (25 hours long)', () => {
      expect(iso(dayStart('2026-10-25', zone))).toBe('2026-10-24T22:00:00.000Z');
      expect(iso(dayStart('2026-10-26', zone))).toBe('2026-10-25T23:00:00.000Z');
    });
  });

  describe('America/Sao_Paulo', () => {
    const zone = 'America/Sao_Paulo';

    it('starts an ordinary day three hours after midnight UTC', () => {
      expect(iso(dayStart('2026-06-10', zone))).toBe('2026-06-10T03:00:00.000Z');
    });

    it('starts at 01:00 local when the clocks jumped over midnight (2018-11-04)', () => {
      // 00:00 local did not exist: the clocks went from 23:59 to 01:00 at 03:00 UTC.
      expect(iso(dayStart('2018-11-04', zone))).toBe('2018-11-04T03:00:00.000Z');
      // The day before ended there, so its next day starts at the same instant.
      expect(iso(nextDayStart('2018-11-03', zone))).toBe('2018-11-04T03:00:00.000Z');
      // And the day after starts at midnight of the new offset (UTC-2).
      expect(iso(dayStart('2018-11-05', zone))).toBe('2018-11-05T02:00:00.000Z');
    });

    it('starts the day the clocks went back at midnight of the standard offset', () => {
      // 2018-02-18: the clocks went from 00:00 back to 23:00 of the day before, at 02:00 UTC.
      expect(iso(dayStart('2018-02-18', zone))).toBe('2018-02-18T03:00:00.000Z');
    });
  });

  it('starts a day east of UTC on the day before', () => {
    expect(iso(dayStart('2026-07-01', 'Asia/Tokyo'))).toBe('2026-06-30T15:00:00.000Z');
    expect(iso(dayStart('2026-07-01', 'Asia/Kolkata'))).toBe('2026-06-30T18:30:00.000Z');
  });

  it('gives a day that never existed the start of the next day (Pacific/Apia, 2011-12-30)', () => {
    const zone = 'Pacific/Apia';
    expect(iso(dayStart('2011-12-30', zone))).toBe(iso(dayStart('2011-12-31', zone)));
    expect(iso(dayStart('2011-12-31', zone))).toBe('2011-12-30T10:00:00.000Z');
    // Both bounds of a between over the missing day are the same instant: an empty range.
    expect(iso(nextDayStart('2011-12-30', zone))).toBe(iso(dayStart('2011-12-30', zone)));
  });

  it('refuses a malformed date', () => {
    expect(() => dayStart('2026-7-1', 'UTC')).toThrow(RangeError);
  });

  it('rolls the next day over a month and a year end', () => {
    expect(iso(nextDayStart('2026-12-31', 'UTC'))).toBe('2027-01-01T00:00:00.000Z');
    expect(iso(nextDayStart('2024-02-28', 'UTC'))).toBe('2024-02-29T00:00:00.000Z');
  });
});
