/** A date and time in the site's time zone, such as `Jan 5, 2026, 3:04 PM`. */
export function formatDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

/** A date in the site's time zone, such as `Jan 5, 2026`. */
export function formatDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'medium' }).format(date);
}

/**
 * A whole number with the thousands separators of `locale`; without one, of the browser's
 * language.
 */
export function formatCount(value: number, locale?: string): string {
  return new Intl.NumberFormat(locale).format(value);
}
