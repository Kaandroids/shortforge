import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from './format.js';

describe('formatDateTime', () => {
  const date = new Date('2026-01-05T23:30:00Z');

  it('formats in the given time zone', () => {
    expect(formatDateTime(date, 'UTC')).toBe('Jan 5, 2026, 11:30 PM');
    expect(formatDateTime(date, 'Asia/Tokyo')).toBe('Jan 6, 2026, 8:30 AM');
  });
});

describe('formatDate', () => {
  it('writes the date alone in the given time zone', () => {
    const date = new Date('2026-01-05T23:30:00Z');
    expect(formatDate(date, 'UTC')).toBe('Jan 5, 2026');
    expect(formatDate(date, 'Europe/Berlin')).toBe('Jan 6, 2026');
  });
});
