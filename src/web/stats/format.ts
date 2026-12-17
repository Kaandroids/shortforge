import { formatDate } from '../../shared/format.js';
import type { Granularity } from '../../shared/stats.js';

/** A day `YYYY-MM-DD` as people write it, such as `Oct 14, 2026`; a calendar day has no zone. */
export function dayLabel(date: string): string {
  return formatDate(new Date(`${date}T12:00:00Z`), 'UTC');
}

/** The month of a day `YYYY-MM-DD`, such as `Oct 2026`. */
export function monthLabel(date: string): string {
  return new Intl.DateTimeFormat('en', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(
    new Date(`${date}T12:00:00Z`),
  );
}

/** The label of the bucket that starts on `date`. */
export function bucketLabel(date: string, granularity: Granularity): string {
  return granularity === 'month' ? monthLabel(date) : dayLabel(date);
}

/** `HH:mm` of an instant in the site time zone. */
export function hourLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/** An average with one decimal; a dash when there is none. */
export function formatAverage(average: number | null): string {
  if (average === null) return '–';
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(average);
}

/** Whole days from `earlier` to `later` (both `YYYY-MM-DD`). */
export function wholeDaysBetween(earlier: string, later: string): number {
  return Math.round(
    (new Date(`${later}T00:00:00Z`).getTime() - new Date(`${earlier}T00:00:00Z`).getTime()) /
      86_400_000,
  );
}
