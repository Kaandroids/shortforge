/** A date and time in the site's time zone, such as `Jan 5, 2026, 3:04 PM`. */
export function formatDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
