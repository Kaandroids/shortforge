import { describe, expect, it } from 'vitest';
import { formatCount, formatDate, formatDateTime } from './format.js';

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

describe('formatCount', () => {
  it('writes the thousands separators of the given locale', () => {
    expect(formatCount(1284, 'en-US')).toBe('1,284');
    expect(formatCount(1284, 'de-DE')).toBe('1.284');
    expect(formatCount(58310, 'en-US')).toBe('58,310');
    expect(formatCount(0, 'en-US')).toBe('0');
  });

  it('follows the runtime locale when none is given', () => {
    expect(formatCount(1284)).toBe(new Intl.NumberFormat().format(1284));
  });
});
