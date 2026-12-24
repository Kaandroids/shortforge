/**
 * Writes every character outside letters, digits, `_`, `-` and `.` as `\u{hex}` and cuts the
 * result to `max` characters, so that stored or typed text cannot send control sequences to a
 * terminal.
 */
export function printable(text: string, max: number): string {
  let result = '';
  for (const character of text) {
    const piece = /^[\p{L}\p{N}_.-]$/u.test(character)
      ? character
      : `\\u{${character.codePointAt(0)?.toString(16) ?? '0'}}`;
    // An escape is never cut in half: it is left out whole when it does not fit.
    if (result.length + piece.length > max) break;
    result += piece;
  }
  return result;
}

const codePattern = /^[A-Z0-9_]{1,64}$/;

/** The value when it is a short upper-case code such as `ER_ACCESS_DENIED_ERROR`, else `unknown`. */
export function safeCode(value: unknown): string {
  return typeof value === 'string' && codePattern.test(value) ? value : 'unknown';
}

/** What a link adds to the total before its logged clicks: the counter minus the log rows, never below 0. */
export function baseClicks(counter: number, rows: number): number {
  return Math.max(0, counter - rows);
}

const MAX_TITLE_CODE_POINTS = 1000;

/**
 * The title to hand to `createLink`: `null` for none or an empty one, else cut to 1,000 code
 * points (a surrogate pair is never cut in half). Links cleans it with the shared rule.
 */
export function cutTitle(title: string | null): string | null {
  if (title === null || title === '') return null;
  if (title.length <= MAX_TITLE_CODE_POINTS) return title;
  const points = Array.from(title);
  return points.length <= MAX_TITLE_CODE_POINTS ? title : points.slice(0, 1000).join('');
}

const timePattern = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const EPOCH = new Date(0);

/** A YOURLS `DATETIME` read as UTC. A zero or invalid value gives 1970-01-01T00:00:00Z, every time. */
export function parseYourlsTime(text: string): Date {
  const match = timePattern.exec(text);
  if (match === null) return new Date(EPOCH);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (year === 0 || month < 1 || month > 12 || day < 1) return new Date(EPOCH);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  date.setUTCFullYear(year);
  const same =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  return same ? date : new Date(EPOCH);
}

/** Every reason a link can be skipped, in the order the report lists them. */
export const SKIP_REASONS = [
  'already_imported',
  'url_scheme',
  'url_invalid',
  'url_too_long',
  'short_url_loop',
  'keyword_invalid',
  'keyword_reserved',
  'keyword_taken',
  'url_duplicate',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

const REFUSAL_REASONS = [
  'url_scheme',
  'url_invalid',
  'url_too_long',
  'short_url_loop',
  'keyword_invalid',
  'keyword_reserved',
  'keyword_taken',
] as const;

/**
 * The skip reason for what `createLink` answered: `existing` or a refusal code. `undefined` for a
 * code that cannot happen here, which the caller treats as an unexpected error.
 */
export function skipReasonOf(answer: string): SkipReason | undefined {
  if (answer === 'existing') return 'url_duplicate';
  return (REFUSAL_REASONS as readonly string[]).includes(answer)
    ? (answer as SkipReason)
    : undefined;
}

/** Codes that YOURLS's geolocation stored for a region or an unknown place, never a country. */
const PLACEHOLDER_COUNTRIES = new Set(['EU', 'AP', 'XX', 'ZZ']);

/**
 * The country of an imported click: the code YOURLS stored, when it is two ASCII letters (checked
 * before upper-casing, so `ß` is not read as `SS`) and not a placeholder; else the country derived
 * from the stored address; else none.
 */
export function chooseCountry(stored: string, derived: string | null): string | null {
  if (/^[A-Za-z]{2}$/.test(stored)) {
    const code = stored.toUpperCase();
    if (!PLACEHOLDER_COUNTRIES.has(code)) return code;
  }
  return derived;
}

/** The referrer to derive a host from: none for YOURLS's `direct` (any case) or an empty value. */
export function referrerOf(stored: string): string | undefined {
  const value = stored.trim();
  return value === '' || value.toLowerCase() === 'direct' ? undefined : stored;
}

const DAY_MS = 86_400_000;

/**
 * The retention cut-off of a run: clicks at or after it become events, older ones daily counts.
 * Whole days of 24 hours before `startedAt`, as the retention task counts them; `undefined` with
 * 0 days (events are kept for ever, so every click is an event).
 */
export function retentionCutoff(startedAt: Date, retentionDays: number): Date | undefined {
  if (retentionDays === 0) return undefined;
  return new Date(startedAt.getTime() - retentionDays * DAY_MS);
}

/** Whether a click at `occurredAt` becomes an event (true) or only a daily count (false). */
export function isEventClick(occurredAt: Date, cutoff: Date | undefined): boolean {
  return cutoff === undefined || occurredAt.getTime() >= cutoff.getTime();
}
