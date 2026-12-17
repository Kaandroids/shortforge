import { describe, expect, it } from 'vitest';
import { addDays, dayOf, dayStart, hourStart, nextDayStart } from './days.js';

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

describe('dayOf', () => {
  it('reads the day of the instant in the zone', () => {
    const instant = new Date('2026-01-15T23:30:00Z');
    expect(dayOf(instant, 'UTC')).toBe('2026-01-15');
    expect(dayOf(instant, 'Europe/Berlin')).toBe('2026-01-16');
    expect(dayOf(instant, 'Asia/Kolkata')).toBe('2026-01-16');
    expect(dayOf(instant, 'America/New_York')).toBe('2026-01-15');
  });

  it('is right around both daylight-saving changes of Europe/Berlin', () => {
    expect(dayOf(new Date('2026-03-28T23:30:00Z'), 'Europe/Berlin')).toBe('2026-03-29');
    expect(dayOf(new Date('2026-03-29T21:59:59Z'), 'Europe/Berlin')).toBe('2026-03-29');
    expect(dayOf(new Date('2026-03-29T22:00:00Z'), 'Europe/Berlin')).toBe('2026-03-30');
    expect(dayOf(new Date('2026-10-24T22:00:00Z'), 'Europe/Berlin')).toBe('2026-10-25');
    expect(dayOf(new Date('2026-10-25T22:59:59Z'), 'Europe/Berlin')).toBe('2026-10-25');
    expect(dayOf(new Date('2026-10-25T23:00:00Z'), 'Europe/Berlin')).toBe('2026-10-26');
  });

  it('agrees with dayStart on the first instant of a day', () => {
    const zone = 'Asia/Kolkata';
    const start = dayStart('2026-06-01', zone);
    expect(dayOf(start, zone)).toBe('2026-06-01');
    expect(dayOf(new Date(start.getTime() - 1), zone)).toBe('2026-05-31');
  });
});

describe('addDays', () => {
  it('steps over month, year and leap-day boundaries in both directions', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-06-15', 0)).toBe('2026-06-15');
    expect(addDays('2026-06-15', -29)).toBe('2026-05-17');
  });

  it('refuses a text that is not a date', () => {
    expect(() => addDays('2026-6-1', 1)).toThrow(RangeError);
  });
});

describe('hourStart', () => {
  it('cuts at the hour of the zone', () => {
    const instant = new Date('2026-06-01T10:47:12.345Z');
    expect(iso(hourStart(instant, 'UTC'))).toBe('2026-06-01T10:00:00.000Z');
    expect(iso(hourStart(instant, 'Europe/Berlin'))).toBe('2026-06-01T10:00:00.000Z');
  });

  it('cuts at the half hour of a zone with a half-hour offset', () => {
    const instant = new Date('2026-06-01T10:47:12.345Z');
    // Asia/Kolkata is UTC+05:30: 16:17 there, so its hour began at 10:30Z.
    expect(iso(hourStart(instant, 'Asia/Kolkata'))).toBe('2026-06-01T10:30:00.000Z');
  });

  it('keeps hours of 3,600 seconds on the days that the clocks change', () => {
    expect(iso(hourStart(new Date('2026-03-29T01:30:00Z'), 'Europe/Berlin'))).toBe(
      '2026-03-29T01:00:00.000Z',
    );
    expect(iso(hourStart(new Date('2026-10-25T00:59:59.999Z'), 'Europe/Berlin'))).toBe(
      '2026-10-25T00:00:00.000Z',
    );
    expect(iso(hourStart(new Date('2026-10-25T01:10:00Z'), 'Europe/Berlin'))).toBe(
      '2026-10-25T01:00:00.000Z',
    );
  });
});
