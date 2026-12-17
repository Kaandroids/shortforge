const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall clock of `timeZone` at the instant `ms`, read as if it were UTC (in milliseconds). */
function wallClock(ms: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const date = new Date(0);
  // setUTCFullYear keeps years below 100 as written.
  date.setUTCFullYear(parts['year'] ?? 1970, (parts['month'] ?? 1) - 1, parts['day'] ?? 1);
  date.setUTCHours(parts['hour'] ?? 0, parts['minute'] ?? 0, parts['second'] ?? 0, 0);
  return date.getTime();
}

/**
 * The UTC instant at which the calendar day `year`-`month`-`day` begins in `timeZone`: the first
 * instant whose wall clock reads that day. A day that starts at 01:00 because the clocks jump over
 * midnight starts then; a midnight that occurs twice starts at its first occurrence. `month` is
 * 1 to 12 and a `day` past the end of the month rolls into the next. A day that never existed
 * answers the start of the day after it.
 */
export function dayStartOf(year: number, month: number, day: number, timeZone: string): Date {
  const midnight = new Date(0);
  midnight.setUTCFullYear(year, month - 1, day);
  midnight.setUTCHours(0, 0, 0, 0);
  const wanted = midnight.getTime();
  // The zone's offsets a day before and a day after are the ones in force on either side of any
  // change near this midnight, and the day starts at the midnight of one of them.
  const offsets = new Set([
    wallClock(wanted - DAY_MS, timeZone) - (wanted - DAY_MS),
    wallClock(wanted + DAY_MS, timeZone) - (wanted + DAY_MS),
  ]);
  const starts = [...offsets]
    .map((offset) => wanted - offset)
    .filter((instant) => {
      const wall = wallClock(instant, timeZone);
      return wall >= wanted && wall < wanted + DAY_MS;
    });
  // A day the zone skipped (Pacific/Apia, 2011-12-30) is empty: it ends where it would begin, so
  // it "starts" with the next day.
  if (starts.length === 0) return dayStartOf(year, month, day + 1, timeZone);
  return new Date(Math.min(...starts));
}

/** `date` is a real day written `YYYY-MM-DD`; the instant at which it begins in `timeZone`. */
export function dayStart(date: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new RangeError('a date is written YYYY-MM-DD');
  return dayStartOf(Number(match[1]), Number(match[2]), Number(match[3]), timeZone);
}

/** The instant at which the day after `date` begins in `timeZone`. */
export function nextDayStart(date: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new RangeError('a date is written YYYY-MM-DD');
  return dayStartOf(Number(match[1]), Number(match[2]), Number(match[3]) + 1, timeZone);
}

const pad = (value: number, width: number) => String(value).padStart(width, '0');

/** The calendar day of `instant` in `timeZone`, written `YYYY-MM-DD`. */
export function dayOf(instant: Date, timeZone: string): string {
  const wall = new Date(wallClock(instant.getTime(), timeZone));
  return `${pad(wall.getUTCFullYear(), 4)}-${pad(wall.getUTCMonth() + 1, 2)}-${pad(wall.getUTCDate(), 2)}`;
}

/** `date` (`YYYY-MM-DD`) moved by `n` days, which may be negative; a calendar step, free of zones. */
export function addDays(date: string, n: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new RangeError('a date is written YYYY-MM-DD');
  const moved = new Date(0);
  moved.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + n);
  return `${pad(moved.getUTCFullYear(), 4)}-${pad(moved.getUTCMonth() + 1, 2)}-${pad(moved.getUTCDate(), 2)}`;
}

const HOUR_MS = 3_600_000;

/**
 * The start of the hour of `instant` on the wall clock of `timeZone`: the instant minus the
 * minutes, seconds and milliseconds that the zone shows at it. Right for zones whose offset
 * is not a whole hour.
 */
export function hourStart(instant: Date, timeZone: string): Date {
  const ms = instant.getTime();
  const millis = ((ms % 1000) + 1000) % 1000;
  // The wall clock is read to the second, so the milliseconds are added back.
  const wall = wallClock(ms, timeZone);
  const sinceHour = ((wall % HOUR_MS) + HOUR_MS) % HOUR_MS;
  return new Date(ms - sinceHour - millis);
}
