import {
  countPoints,
  GRANULARITIES,
  isRealDay,
  STATS_BOUNDS,
  type Granularity,
  type StatsQuery,
  type StatsQueryInput,
} from '../../shared/stats.js';
import { addDays } from '../../shared/days.js';
import { problem, type FieldError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

/** The days of the default range: `to` and the 29 days before it. */
const DEFAULT_DAYS = 30;

/**
 * Checks a statistics query and fills in the defaults. `today` is the current day in the site
 * time zone. A refusal is a validation problem naming `query.from`, `query.to` or
 * `query.granularity`; nothing here reaches SQL.
 */
export function parseStatsQuery(raw: StatsQueryInput, context: { today: string }): StatsQuery {
  const errors: FieldError[] = [];
  const invalid = (field: string, message: string) => errors.push({ field, message });
  if (raw.from !== undefined && !isRealDay(raw.from)) {
    invalid('query.from', t('stats.dateInvalid'));
  }
  if (raw.to !== undefined && !isRealDay(raw.to)) invalid('query.to', t('stats.dateInvalid'));
  const requested = raw.granularity;
  if (requested !== undefined && !(GRANULARITIES as readonly string[]).includes(requested)) {
    invalid('query.granularity', t('stats.granularityInvalid'));
  }
  if (errors.length > 0) throw problem.validation(errors);

  const granularity = (requested ?? 'day') as Granularity;
  const to = raw.to ?? context.today;
  const from = raw.from ?? addDays(to, 1 - DEFAULT_DAYS);
  if (to > context.today) invalid('query.to', t('stats.toInFuture'));
  else if (from > to) invalid('query.to', t('stats.toBeforeFrom'));
  else if (countPoints(from, to, granularity) > STATS_BOUNDS[granularity]) {
    invalid('query.from', t('stats.tooManyPoints'));
  }
  if (errors.length > 0) throw problem.validation(errors);
  return { from, to, granularity };
}
