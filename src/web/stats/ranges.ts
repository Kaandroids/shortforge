import { addDays } from '../../shared/days.js';
import {
  countPoints,
  dayNumber,
  GRANULARITIES,
  STATS_BOUNDS,
  type Granularity,
  type StatsSummary,
} from '../../shared/stats.js';

/** The ranges a visitor can choose, shortest first. */
export const PRESETS = ['24h', '7d', '30d', '12m', 'all'] as const;

export type Preset = (typeof PRESETS)[number];

export function isPreset(value: unknown): value is Preset {
  return typeof value === 'string' && (PRESETS as readonly string[]).includes(value);
}

export function isGranularity(value: unknown): value is Granularity {
  return typeof value === 'string' && (GRANULARITIES as readonly string[]).includes(value);
}

/** The most months "All time" reaches back: the 120-month bound. */
const MAX_MONTHS = STATS_BOUNDS.month;

/** What a preset asks of the server: the first day and the bucket size; the end is left to it. */
export interface PresetRange {
  from: string;
  granularity: Granularity;
  /** The link is older than the bound: the range starts later than its creation day. */
  capped: boolean;
}

/** The 1st of the month `months` before the month of `day`. */
function firstOfMonthBack(day: string, months: number): string {
  const total = Number(day.slice(0, 4)) * 12 + (Number(day.slice(5, 7)) - 1) - months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

/**
 * The request of a preset, from today and the creation day in the site time zone. `undefined` for
 * "Last 24 hours", which is drawn from the hourly figures every answer carries.
 */
export function presetRange(
  preset: Preset,
  today: string,
  createdDay: string,
): PresetRange | undefined {
  switch (preset) {
    case '24h':
      return undefined;
    case '7d':
      return { from: addDays(today, -6), granularity: 'day', capped: false };
    case '30d':
      return { from: addDays(today, -29), granularity: 'day', capped: false };
    case '12m':
      return { from: firstOfMonthBack(today, 11), granularity: 'month', capped: false };
    case 'all': {
      // A creation day after today (a clock that differs) counts as today.
      const created = dayNumber(createdDay) > dayNumber(today) ? today : createdDay;
      if (countPoints(created, today, 'day') <= STATS_BOUNDS.day) {
        return { from: created, granularity: 'day', capped: false };
      }
      if (countPoints(created, today, 'week') <= STATS_BOUNDS.week) {
        return { from: created, granularity: 'week', capped: false };
      }
      if (countPoints(created, today, 'month') <= MAX_MONTHS) {
        return { from: created, granularity: 'month', capped: false };
      }
      return { from: firstOfMonthBack(today, MAX_MONTHS - 1), granularity: 'month', capped: true };
    }
  }
}

/** The granularity a preset opens with. */
export function defaultGranularity(preset: Preset, today: string, createdDay: string): Granularity {
  return presetRange(preset, today, createdDay)?.granularity ?? 'day';
}

/** The granularities whose number of points from `from` to `today` is within the bounds. */
export function allowedGranularities(from: string, today: string): Granularity[] {
  return GRANULARITIES.filter((g) => countPoints(from, today, g) <= STATS_BOUNDS[g]);
}

/**
 * What the public page asks for. `search` is the query string of the figures call (empty for the
 * default 30 days by day, and for the last 24 hours), so the same query is never made twice.
 */
export interface ResolvedRange {
  preset: Preset;
  granularity: Granularity;
  search: string;
  capped: boolean;
}

/** Resolves a preset and a wanted granularity (or none) to the call it needs. */
export function resolveRange(
  preset: Preset,
  wanted: Granularity | undefined,
  today: string,
  createdDay: string,
): ResolvedRange {
  const base = presetRange(preset, today, createdDay);
  if (base === undefined) return { preset, granularity: 'day', search: '', capped: false };
  const allowed = allowedGranularities(base.from, today);
  const granularity = wanted !== undefined && allowed.includes(wanted) ? wanted : base.granularity;
  const isDefault = preset === '30d' && granularity === 'day';
  return {
    preset,
    granularity,
    search: isDefault ? '' : `from=${base.from}&granularity=${granularity}`,
    capped: base.capped,
  };
}

/**
 * The range a page opens on when the address names none: the shortest preset with clicks. It reads
 * the summary of the 30-day answer. When only the 12-month and all-time figures can tell, the
 * answer is `'check-12m'`: the caller loads the 12-month answer and passes its clicks to
 * `autoPresetAfter12m`.
 */
export function autoPreset(summary: StatsSummary): Preset | 'check-12m' {
  const { ranges } = summary;
  if (ranges['24h'].hits > 0) return '24h';
  if (ranges['7d'].hits > 0) return '7d';
  if (ranges['30d'].hits > 0) return '30d';
  if (ranges.all.hits > 0) return 'check-12m';
  return '30d';
}

/** After `autoPreset` said `'check-12m'`: 12 months when it has clicks, else All time. */
export function autoPresetAfter12m(clicksIn12Months: number): Preset {
  return clicksIn12Months > 0 ? '12m' : 'all';
}
