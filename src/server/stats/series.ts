import { bucketStart, nextBucketStart, type StatsQuery } from '../../shared/stats.js';

export interface DayCount {
  /** `YYYY-MM-DD`. */
  day: string;
  count: number;
}

/**
 * One point per bucket of the range, zero buckets included, nothing thinned. A point is dated by
 * the first day of its bucket; the first bucket starts at `from`, the last ends at `to`.
 */
export function buildSeries(
  rows: readonly DayCount[],
  range: StatsQuery,
): { date: string; count: number }[] {
  const sums = new Map<string, number>();
  for (const { day, count } of rows) {
    if (day < range.from || day > range.to) continue;
    const key = bucketStart(day, range.granularity);
    sums.set(key, (sums.get(key) ?? 0) + count);
  }
  const points: { date: string; count: number }[] = [];
  let start = bucketStart(range.from, range.granularity);
  while (start <= range.to) {
    points.push({ date: start < range.from ? range.from : start, count: sums.get(start) ?? 0 });
    start = nextBucketStart(start, range.granularity);
  }
  return points;
}

/** Hits and the average per `divisor`, rounded to 2 decimals; null for a divisor of 0. */
export function figure(hits: number, divisor: number): { hits: number; average: number | null } {
  return { hits, average: divisor > 0 ? Math.round((hits / divisor) * 100) / 100 : null };
}

/**
 * The top rows of a count query and the rest: `other` is `known` minus the listed counts, so it
 * is the real sum of everything that is not listed.
 */
export function splitTop<K>(
  rows: readonly { key: K; count: number }[],
  known: number,
  limit = 20,
): { items: { key: K; count: number }[]; other: number } {
  const items = rows.slice(0, limit);
  return { items, other: known - items.reduce((sum, row) => sum + row.count, 0) };
}
