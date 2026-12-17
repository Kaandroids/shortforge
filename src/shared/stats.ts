import { z } from 'zod';

// The click-field rules, used by deriveClickFields, by recordClick and by the statistics answers.

/** Browser names that are stored, as Bowser names them. Any other name is stored as `Other`. */
export const BROWSERS = [
  'Chrome',
  'Chromium',
  'Firefox',
  'Safari',
  'Microsoft Edge',
  'Opera',
  'Samsung Internet for Android',
  'Yandex Browser',
  'UC Browser',
  'Vivaldi',
  'Internet Explorer',
  'Android Browser',
  'Electron',
  'Other',
] as const;

/** Operating-system names that are stored, as Bowser names them. Any other name is `Other`. */
export const OPERATING_SYSTEMS = [
  'Windows',
  'macOS',
  'iOS',
  'Android',
  'Linux',
  'Chrome OS',
  'Windows Phone',
  'HarmonyOS',
  'Other',
] as const;

export const DEVICES = ['desktop', 'mobile', 'tablet', 'bot', 'other'] as const;

export type Device = (typeof DEVICES)[number];

/** The longest host name, in characters. */
export const MAX_REFERRER_HOST_LENGTH = 253;

/** The five coarse fields of one click; every one may be null. */
export const clickFieldsSchema = z.object({
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  referrerHost: z
    .string()
    .min(1)
    .max(MAX_REFERRER_HOST_LENGTH)
    .refine((host) => host === host.toLowerCase())
    .nullable(),
  browser: z.enum(BROWSERS).nullable(),
  os: z.enum(OPERATING_SYSTEMS).nullable(),
  device: z.enum(DEVICES).nullable(),
});

export type ClickFields = z.infer<typeof clickFieldsSchema>;

// The statistics query, its buckets and the answers of the figure endpoints.

export const GRANULARITIES = ['day', 'week', 'month'] as const;

export type Granularity = (typeof GRANULARITIES)[number];

/** The most points a series may have, by granularity. */
export const STATS_BOUNDS: Readonly<Record<Granularity, number>> = {
  day: 366,
  week: 156,
  month: 120,
};

/** The query of the statistics endpoints, before `parseStatsQuery` has checked the values. */
export const statsQuerySchema = z.strictObject({
  from: z
    .string()
    .optional()
    .describe(
      'First day of the range as YYYY-MM-DD, in the site time zone. Default 29 days before `to`.',
    ),
  to: z
    .string()
    .optional()
    .describe('Last day of the range as YYYY-MM-DD. Default today; it cannot be after today.'),
  granularity: z
    .string()
    .optional()
    .describe('Bucket size of the series: day, week (Monday start) or month. Default day.')
    .meta({ enum: [...GRANULARITIES] }),
});

export type StatsQueryInput = z.infer<typeof statsQuerySchema>;

/** A statistics query whose values and combinations have been checked. */
export interface StatsQuery {
  from: string;
  to: string;
  granularity: Granularity;
}

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The number of days from 1970-01-01 to `date` (`YYYY-MM-DD`), negative before it. */
export function dayNumber(date: string): number {
  const match = DAY_PATTERN.exec(date);
  if (match === null) throw new RangeError('a date is written YYYY-MM-DD');
  const moved = new Date(0);
  moved.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.round(moved.getTime() / 86_400_000);
}

/** `date` is a real day written `YYYY-MM-DD`, from 1970-01-01 on. */
export function isRealDay(date: string): boolean {
  const match = DAY_PATTERN.exec(date);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1970) return false;
  const moved = new Date(0);
  moved.setUTCFullYear(year, month - 1, day);
  return (
    moved.getUTCFullYear() === year &&
    moved.getUTCMonth() === month - 1 &&
    moved.getUTCDate() === day
  );
}

const pad = (value: number, width: number) => String(value).padStart(width, '0');

function fromDayNumber(days: number): string {
  const moved = new Date(days * 86_400_000);
  return `${pad(moved.getUTCFullYear(), 4)}-${pad(moved.getUTCMonth() + 1, 2)}-${pad(moved.getUTCDate(), 2)}`;
}

/** The first day of the bucket that holds `date`: itself, the Monday of its week or the 1st. */
export function bucketStart(date: string, granularity: Granularity): string {
  if (granularity === 'day') return date;
  if (granularity === 'month') return `${date.slice(0, 7)}-01`;
  // 1970-01-01 was a Thursday, so day number 4 is the first Monday.
  const n = dayNumber(date);
  return fromDayNumber(n - ((((n + 3) % 7) + 7) % 7));
}

/** The first day of the bucket after the one that starts at `start`. */
export function nextBucketStart(start: string, granularity: Granularity): string {
  if (granularity === 'day') return fromDayNumber(dayNumber(start) + 1);
  if (granularity === 'week') return fromDayNumber(dayNumber(start) + 7);
  const year = Number(start.slice(0, 4));
  const month = Number(start.slice(5, 7));
  return month === 12 ? `${pad(year + 1, 4)}-01-01` : `${pad(year, 4)}-${pad(month + 1, 2)}-01`;
}

/** The number of points of a series from `from` to `to`; the first and last buckets are cut. */
export function countPoints(from: string, to: string, granularity: Granularity): number {
  if (granularity === 'day') return dayNumber(to) - dayNumber(from) + 1;
  if (granularity === 'week') {
    return (dayNumber(bucketStart(to, 'week')) - dayNumber(bucketStart(from, 'week'))) / 7 + 1;
  }
  const months = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  return months(to) - months(from) + 1;
}

const count = z.number().int().nonnegative();

export const rangeSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  granularity: z.enum(GRANULARITIES),
});

/** One point per bucket, dated by the first day of the bucket. */
export const seriesSchema = z.array(z.object({ date: z.iso.date(), count }));

export const hoursSchema = z.array(z.object({ hour: z.iso.datetime(), count })).length(24);

const figureSchema = z.object({ hits: count, average: z.number().nullable() });

export const summarySchema = z
  .object({
    ranges: z.object({
      '24h': figureSchema,
      '7d': figureSchema,
      '30d': figureSchema,
      all: figureSchema,
    }),
    createdAt: z.iso.datetime().nullable(),
    bestDay: z.object({ date: z.iso.date(), count }).nullable(),
  })
  .meta({ id: 'StatsSummary' });

/** At most 20 countries; `other` holds the rest of the known ones, `unknown` the clicks without. */
export const countriesSchema = z
  .object({
    items: z
      .array(z.object({ code: z.string().regex(/^[A-Z]{2}$/), name: z.string(), count }))
      .max(20),
    other: count,
    unknown: count,
  })
  .meta({ id: 'CountryBreakdown' });

/** At most 20 hosts; `other` holds the rest of the referred clicks, `direct` those without. */
export const referrersSchema = z
  .object({
    items: z.array(z.object({ host: z.string(), count })).max(20),
    other: count,
    direct: count,
    referred: count,
  })
  .meta({ id: 'ReferrerBreakdown' });

export const breakdownFromSchema = z.object({ date: z.iso.date(), retentionDays: count });

const linkPart = {
  keyword: z.string(),
  shortUrl: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
};

export const linkStatsSchema = z
  .object({
    link: z.object({ id: z.number().int(), ...linkPart }),
    timezone: z.string(),
    range: rangeSchema,
    total: count,
    series: seriesSchema,
    last24Hours: hoursSchema,
    summary: summarySchema,
    countries: countriesSchema,
    referrers: referrersSchema,
    breakdownFrom: breakdownFromSchema,
  })
  .meta({ id: 'LinkStats' });

export type LinkStats = z.infer<typeof linkStatsSchema>;

/** The public subset of a link's figures: no referrers, no link id, nothing about the visitors. */
export const publicLinkStatsSchema = z
  .object({
    link: z.object(linkPart),
    timezone: z.string(),
    range: rangeSchema,
    total: count,
    series: seriesSchema,
    last24Hours: hoursSchema,
    summary: summarySchema,
    countries: countriesSchema,
    breakdownFrom: breakdownFromSchema,
  })
  .meta({ id: 'PublicLinkStats' });

export type PublicLinkStats = z.infer<typeof publicLinkStatsSchema>;

export const overallStatsSchema = z
  .object({
    timezone: z.string(),
    range: rangeSchema,
    totalLinks: count,
    totalClicks: count,
    series: seriesSchema,
    last24Hours: hoursSchema,
    summary: summarySchema,
    countries: countriesSchema,
    referrers: referrersSchema,
    breakdownFrom: breakdownFromSchema,
  })
  .meta({ id: 'OverallStats' });

export type OverallStats = z.infer<typeof overallStatsSchema>;
export type StatsSummary = z.infer<typeof summarySchema>;
export type CountryBreakdown = z.infer<typeof countriesSchema>;
export type ReferrerBreakdown = z.infer<typeof referrersSchema>;
