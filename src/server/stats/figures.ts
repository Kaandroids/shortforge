import { sql, type SQL } from 'drizzle-orm';
import { countryName } from '../../shared/countries.js';
import { addDays, dayOf, dayStart, hourStart, nextDayStart } from '../../shared/days.js';
import { problem, ProblemError } from '../../shared/problem.js';
import {
  dayNumber,
  type CountryBreakdown,
  type LinkStats,
  type OverallStats,
  type ReferrerBreakdown,
  type StatsQuery,
  type StatsSummary,
} from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { getLinkById, getLinkTotals, shortUrlFor } from '../links/index.js';
import type { Config, Db, DbTransaction, Logger } from '../operations/index.js';
import { buildSeries, figure, splitTop, type DayCount } from './series.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STATEMENT_TIMEOUT = '5s';

/** At most this many statistics reads run at once, public and admin together. */
export const READ_GATE_MAX = 2;
/** A read that cannot start within this many milliseconds is refused. */
export const READ_GATE_WAIT_MS = 1000;

export interface ReadGate {
  /** Runs `work` once a place is free; throws a 503 Problem after the wait limit. */
  run<T>(work: () => Promise<T>): Promise<T>;
}

/** The gate of ADR 0028: `max` concurrent reads, a refused request after `waitMs`. */
export function createReadGate(max = READ_GATE_MAX, waitMs = READ_GATE_WAIT_MS): ReadGate {
  let active = 0;
  const waiting: { start: () => void; refuse: () => void }[] = [];
  const acquire = (): Promise<void> => {
    if (active < max) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        start: () => {
          clearTimeout(timer);
          resolve();
        },
        refuse: () => {
          reject(
            new ProblemError('unavailable', { retryAfter: 5, headers: { 'Retry-After': '5' } }),
          );
        },
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.refuse();
      }, waitMs);
      waiting.push(waiter);
    });
  };
  const release = () => {
    const next = waiting.shift();
    // The place passes to the next waiter without being freed.
    if (next === undefined) active -= 1;
    else next.start();
  };
  return {
    async run(work) {
      await acquire();
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}

function isStatementTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    if ((current as { code?: unknown }).code === '57014') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

// The figure queries. `linkId` undefined means all links. Every instant is computed in TypeScript
// and passed as a timestamp, every day as a date; PostgreSQL does no time-zone arithmetic.

const forLink = (linkId: number | undefined): SQL =>
  linkId === undefined ? sql`true` : sql`link_id = ${linkId}`;
const instant = (value: Date): SQL => sql`${value.toISOString()}::timestamptz`;

/** The daily counts of the days `from` to `to`, by day. */
export const dailyRowsSql = (linkId: number | undefined, from: string, to: string): SQL => sql`
  SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(count)::bigint AS n
    FROM click_daily
   WHERE ${forLink(linkId)} AND day BETWEEN ${from}::date AND ${to}::date
   GROUP BY day ORDER BY day`;

/** The clicks of the last 7 and the last 30 days, which end today. */
export const recentSumsSql = (linkId: number | undefined, today: string): SQL => sql`
  SELECT coalesce(sum(count) FILTER (WHERE day >= ${addDays(today, -6)}::date), 0)::bigint AS d7,
         coalesce(sum(count), 0)::bigint AS d30
    FROM click_daily
   WHERE ${forLink(linkId)} AND day BETWEEN ${addDays(today, -29)}::date AND ${today}::date`;

/** The best day of all time: the highest count, the earliest among ties. */
export const bestDaySql = (linkId: number | undefined): SQL => sql`
  SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(count)::bigint AS n
    FROM click_daily
   WHERE ${forLink(linkId)}
   GROUP BY day ORDER BY n DESC, day ASC LIMIT 1`;

/** The clicks of the 24 hours that start at `h0`, by hour. */
export const hourlySql = (linkId: number | undefined, h0: Date): SQL => sql`
  SELECT floor(extract(epoch FROM occurred_at - ${instant(h0)}) / 3600)::int AS bucket,
         count(*)::bigint AS n
    FROM click_events
   WHERE ${forLink(linkId)} AND occurred_at >= ${instant(h0)}
     AND occurred_at < ${instant(new Date(h0.getTime() + 24 * HOUR_MS))}
   GROUP BY bucket`;

/** The clicks of a window of events and how many have no country and no referrer host. */
export const breakdownCountsSql = (linkId: number | undefined, b0: Date, t1: Date): SQL => sql`
  SELECT count(*)::bigint AS total,
         count(*) FILTER (WHERE country IS NULL)::bigint AS unknown,
         count(*) FILTER (WHERE referrer_host IS NULL)::bigint AS direct
    FROM click_events
   WHERE ${forLink(linkId)} AND occurred_at >= ${instant(b0)} AND occurred_at < ${instant(t1)}`;

/** The 20 countries with the most clicks in the window; ties by code in byte order. */
export const topCountriesSql = (linkId: number | undefined, b0: Date, t1: Date): SQL => sql`
  SELECT country AS key, count(*)::bigint AS n
    FROM click_events
   WHERE ${forLink(linkId)} AND occurred_at >= ${instant(b0)} AND occurred_at < ${instant(t1)}
     AND country IS NOT NULL
   GROUP BY country ORDER BY n DESC, country COLLATE "C" LIMIT 20`;

/** The 20 referrer hosts with the most clicks in the window; ties by host in byte order. */
export const topReferrersSql = (linkId: number | undefined, b0: Date, t1: Date): SQL => sql`
  SELECT referrer_host AS key, count(*)::bigint AS n
    FROM click_events
   WHERE ${forLink(linkId)} AND occurred_at >= ${instant(b0)} AND occurred_at < ${instant(t1)}
     AND referrer_host IS NOT NULL
   GROUP BY referrer_host ORDER BY n DESC, referrer_host COLLATE "C" LIMIT 20`;

export interface FiguresDeps {
  db: Db;
  config: Pick<Config, 'publicUrl' | 'siteTimezone' | 'clickRetentionDays'>;
  log: Pick<Logger, 'warn'>;
  now: () => Date;
  gate: ReadGate;
  /** Test seam: runs inside the read transaction after its settings are made. */
  inTransaction?: (tx: DbTransaction) => Promise<void>;
}

/** What both answers share, read from one snapshot. */
interface Shared {
  series: { date: string; count: number }[];
  last24Hours: { hour: string; count: number }[];
  ranges: Pick<StatsSummary['ranges'], '24h' | '7d' | '30d'>;
  bestDay: StatsSummary['bestDay'];
  countries: CountryBreakdown;
  referrers: ReferrerBreakdown;
  breakdownFrom: { date: string; retentionDays: number };
  today: string;
}

async function readShared(
  deps: FiguresDeps,
  tx: DbTransaction,
  linkId: number | undefined,
  query: StatsQuery,
): Promise<Shared> {
  const zone = deps.config.siteTimezone;
  const now = deps.now();
  const today = dayOf(now, zone);

  const daily = await tx.execute<{
    day: string;
    n: string;
  }>(dailyRowsSql(linkId, query.from, query.to));
  const dayRows: DayCount[] = daily.rows.map((row) => ({ day: row.day, count: Number(row.n) }));
  const series = buildSeries(dayRows, query);

  const recent = await tx.execute<{
    d7: string;
    d30: string;
  }>(recentSumsSql(linkId, today));
  const best = await tx.execute<{ day: string; n: string }>(bestDaySql(linkId));
  const bestRow = best.rows[0];

  const h0 = new Date(hourStart(now, zone).getTime() - 23 * HOUR_MS);
  const hourly = await tx.execute<{ bucket: number; n: string }>(hourlySql(linkId, h0));
  const perHour = new Map(hourly.rows.map((row) => [Number(row.bucket), Number(row.n)]));
  const last24Hours = Array.from({ length: 24 }, (_, i) => ({
    hour: new Date(h0.getTime() + i * HOUR_MS).toISOString(),
    count: perHour.get(i) ?? 0,
  }));
  const hits24 = last24Hours.reduce((sum, hour) => sum + hour.count, 0);

  const retentionDays = deps.config.clickRetentionDays;
  const retained =
    retentionDays === 0
      ? query.from
      : addDays(dayOf(new Date(now.getTime() - retentionDays * DAY_MS), zone), 1);
  const breakdownFrom = { date: retained > query.from ? retained : query.from, retentionDays };

  let countries: CountryBreakdown = { items: [], other: 0, unknown: 0 };
  let referrers: ReferrerBreakdown = { items: [], other: 0, direct: 0, referred: 0 };
  if (breakdownFrom.date <= query.to) {
    const b0 = dayStart(breakdownFrom.date, zone);
    const t1 = nextDayStart(query.to, zone);
    const counts = await tx.execute<{
      total: string;
      unknown: string;
      direct: string;
    }>(breakdownCountsSql(linkId, b0, t1));
    const total = Number(counts.rows[0]?.total ?? 0);
    const unknown = Number(counts.rows[0]?.unknown ?? 0);
    const direct = Number(counts.rows[0]?.direct ?? 0);
    const topCountries = await tx.execute<{
      key: string;
      n: string;
    }>(topCountriesSql(linkId, b0, t1));
    const topHosts = await tx.execute<{
      key: string;
      n: string;
    }>(topReferrersSql(linkId, b0, t1));
    const byCountry = splitTop(
      topCountries.rows.map((row) => ({ key: row.key, count: Number(row.n) })),
      total - unknown,
    );
    const byHost = splitTop(
      topHosts.rows.map((row) => ({ key: row.key, count: Number(row.n) })),
      total - direct,
    );
    countries = {
      items: byCountry.items.map(({ key, count }) => ({
        code: key,
        name: countryName(key),
        count,
      })),
      other: byCountry.other,
      unknown,
    };
    referrers = {
      items: byHost.items.map(({ key, count }) => ({ host: key, count })),
      other: byHost.other,
      direct,
      referred: total - direct,
    };
  }

  const sevenDays = Number(recent.rows[0]?.d7 ?? 0);
  const thirtyDays = Number(recent.rows[0]?.d30 ?? 0);
  return {
    series,
    last24Hours,
    ranges: {
      '24h': figure(hits24, 24),
      '7d': figure(sevenDays, 7),
      '30d': figure(thirtyDays, 30),
    },
    bestDay: bestRow === undefined ? null : { date: bestRow.day, count: Number(bestRow.n) },
    countries,
    referrers,
    breakdownFrom,
    today,
  };
}

export interface Figures {
  /** The figures of one link, or undefined when it does not exist. */
  getLinkStats(linkId: number, query: StatsQuery): Promise<LinkStats | undefined>;
  getOverallStats(query: StatsQuery): Promise<OverallStats>;
}

/**
 * The figure queries. Each answer is read in one read-only repeatable-read transaction with a
 * statement timeout of 5 s, behind the read gate, so the figures agree and nothing runs long.
 */
export function createFigures(deps: FiguresDeps): Figures {
  const zone = deps.config.siteTimezone;

  function read<T>(work: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return deps.gate.run(async () => {
      try {
        return await deps.db.transaction(
          async (tx) => {
            await tx.execute(
              sql`SET LOCAL statement_timeout = ${sql.raw(`'${STATEMENT_TIMEOUT}'`)}`,
            );
            await deps.inTransaction?.(tx);
            return work(tx);
          },
          { accessMode: 'read only', isolationLevel: 'repeatable read' },
        );
      } catch (error) {
        if (isStatementTimeout(error)) {
          // The SQLSTATE only: never the query text or its parameters.
          deps.log.warn({ sqlstate: '57014' }, t('stats.readTimeout'));
          throw problem.unavailable();
        }
        throw error;
      }
    });
  }

  return {
    getLinkStats: (linkId, query) =>
      read(async (tx) => {
        const link = await getLinkById(tx, linkId);
        if (link === undefined) return undefined;
        const shared = await readShared(deps, tx, linkId, query);
        const createdAt = link.createdAt.toISOString();
        const age = Math.max(0, dayNumber(shared.today) - dayNumber(dayOf(link.createdAt, zone)));
        return {
          link: {
            id: link.id,
            keyword: link.keyword,
            shortUrl: shortUrlFor(deps.config.publicUrl, link.keyword),
            url: link.url,
            title: link.title,
            createdAt,
          },
          timezone: zone,
          range: query,
          total: link.clickCount,
          series: shared.series,
          last24Hours: shared.last24Hours,
          summary: {
            ranges: { ...shared.ranges, all: figure(link.clickCount, age) },
            createdAt,
            bestDay: shared.bestDay,
          },
          countries: shared.countries,
          referrers: shared.referrers,
          breakdownFrom: shared.breakdownFrom,
        };
      }),
    getOverallStats: (query) =>
      read(async (tx) => {
        const totals = await getLinkTotals(tx);
        const shared = await readShared(deps, tx, undefined, query);
        return {
          timezone: zone,
          range: query,
          totalLinks: totals.links,
          totalClicks: totals.clicks,
          series: shared.series,
          last24Hours: shared.last24Hours,
          summary: {
            ranges: { ...shared.ranges, all: { hits: totals.clicks, average: null } },
            createdAt: null,
            bestDay: shared.bestDay,
          },
          countries: shared.countries,
          referrers: shared.referrers,
          breakdownFrom: shared.breakdownFrom,
        };
      }),
  };
}
