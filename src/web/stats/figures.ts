import { type PublicLinkStats } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import type { ClickPoint } from './charts/ClicksChart.js';
import { bucketLabel, dayLabel, hourLabel } from './format.js';

/** The part of an answer the traffic chart is drawn from; both statistics answers have it. */
export type TrafficFigures = Pick<
  PublicLinkStats,
  'range' | 'series' | 'last24Hours' | 'timezone' | 'summary'
>;

/** The chart of the traffic tab: its points, its name for assistive technology and its first column. */
export interface TrafficView {
  points: ClickPoint[];
  name: string;
  columnLabel: string;
}

/**
 * The index of the point that holds the best day: the point of the day itself, or the bucket that
 * holds it with week or month granularity; -1 when the best day is outside the range.
 */
export function bestPointIndex(
  series: readonly { date: string }[],
  bestDay: string | undefined,
  range: { from: string; to: string },
): number {
  if (bestDay === undefined || bestDay < range.from || bestDay > range.to) return -1;
  // A point is dated by its bucket's first day, or by `from` when the bucket is cut there: the
  // bucket of the day is the last point that starts on or before it.
  let found = -1;
  series.forEach((point, index) => {
    if (point.date <= bestDay) found = index;
  });
  return found;
}

/**
 * The points of the traffic chart. `highlightBest` marks the bucket of the best day (with a badge
 * naming the day), which the admin panel does and the public page does not.
 */
export function trafficView(
  data: TrafficFigures,
  hours: boolean,
  highlightBest = false,
): TrafficView {
  const { granularity } = data.range;
  const best =
    hours || !highlightBest
      ? -1
      : bestPointIndex(data.series, data.summary.bestDay?.date, data.range);
  const points: ClickPoint[] = hours
    ? data.last24Hours.map((hour) => ({
        label: hourLabel(hour.hour, data.timezone),
        count: hour.count,
      }))
    : data.series.map((point, index) => ({
        label: bucketLabel(point.date, granularity),
        count: point.count,
        ...(index === best
          ? {
              best: true,
              badge: t('web.stats.bestBadge', {
                date: dayLabel(data.summary.bestDay?.date ?? point.date),
              }),
            }
          : {}),
      }));
  const name = hours
    ? t('web.stats.chartHour')
    : t(
        granularity === 'month'
          ? 'web.stats.chartMonth'
          : granularity === 'week'
            ? 'web.stats.chartWeek'
            : 'web.stats.chartDay',
        { from: dayLabel(data.range.from), to: dayLabel(data.range.to) },
      );
  const columnLabel = hours
    ? t('web.stats.colHour')
    : granularity === 'month'
      ? t('web.stats.colMonth')
      : granularity === 'week'
        ? t('web.stats.colWeek')
        : t('web.stats.colDay');
  return { points, name, columnLabel };
}
