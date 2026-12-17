import { sql, type SQL } from 'drizzle-orm';
import { countryName } from '../../shared/countries.js';
import { addDays, dayOf, dayStart, hourStart, nextDayStart } from '../../shared/days.js';
import { ProblemError } from '../../shared/problem.js';
import {
  dayNumber,
  type CountryBreakdown,
  type LinkStats,
  type OverallStats,
  type PublicLinkStats,
  type ReferrerBreakdown,
  type StatsQuery,
  type StatsSummary,
} from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { findByKeyword, getLinkById, getLinkTotals, shortUrlFor } from '../links/index.js';
import {
  isStatementTimeout,
  type Config,
  type Db,
  type DbTransaction,
  type Logger,
} from '../operations/index.js';
import type { LinkRecord } from '../links/index.js';
import { buildSeries, figure, splitTop, type DayCount } from './series.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const STATEMENT_TIMEOUT = '5s';
/** One read of about seven statements holds its gate place for about this long at most. */
const READ_LIMIT_MS = 10_000;

/** At most this many statistics reads run at once, public and admin together. */
export const READ_GATE_MAX = 2;
/** Of those places, public reads may hold at most this many, so admin reads always find one. */
export const READ_GATE_PUBLIC_MAX = 1;
/** A read that cannot start within this many milliseconds is refused. */
export const READ_GATE_WAIT_MS = 1000;
/** At most this many reads wait for a place; one more is refused at once. */
export const READ_GATE_QUEUE_MAX = 50;

export interface ReadGate {
  /**
   * Runs `work` once a place is free (a public read needs a public place as well); throws a 503
   * Problem after the wait limit, or at once when the waiting list is full.
   */
  run<T>(work: () => Promise<T>, options?: { public?: boolean }): Promise<T>;
}

const refusal = () =>
  new ProblemError('unavailable', { retryAfter: 5, headers: { 'Retry-After': '5' } });

/** The gate of ADR 0028: places for concurrent reads, a bounded waiting list, a wait limit. */
export function createReadGate(
  max = READ_GATE_MAX,
  waitMs = READ_GATE_WAIT_MS,
  publicMax = READ_GATE_PUBLIC_MAX,
  queueMax = READ_GATE_QUEUE_MAX,
): ReadGate {
  let active = 0;
  let activePublic = 0;
  const waiting: { isPublic: boolean; start: () => void; refuse: () => void }[] = [];
  const fits = (isPublic: boolean) => active < max && (!isPublic || activePublic < publicMax);
  const take = (isPublic: boolean) => {
    active += 1;
    if (isPublic) activePublic += 1;
  };
  const acquire = (isPublic: boolean): Promise<void> => {
    if (fits(isPublic)) {
      take(isPublic);
      return Promise.resolve();
    }
    if (waiting.length >= queueMax) return Promise.reject(refusal());
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        isPublic,
        start: () => {
          clearTimeout(timer);
          take(isPublic);
          resolve();
        },
        refuse: () => reject(refusal()),
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.refuse();
      }, waitMs);
      waiting.push(waiter);
    });
  };
  const release = (isPublic: boolean) => {
    active -= 1;
    if (isPublic) activePublic -= 1;
    // The first waiter that fits goes next; a public read held back by its share does not
    // block an admin read behind it.
    const index = waiting.findIndex((waiter) => fits(waiter.isPublic));
    if (index >= 0) waiting.splice(index, 1)[0]?.start();
  };
  return {
    async run(work, options = {}) {
      const isPublic = options.public === true;
      await acquire(isPublic);
      try {
        return await work();
      } finally {
        release(isPublic);
      }
    },
  };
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

/** The error of a read that ran over its overall limit; it takes the path of a statement timeout. */
const readTooLong = () => Object.assign(new Error('read over its limit'), { code: '57014' });

export interface FiguresDeps {
  db: Db;
  config: Pick<Config, 'publicUrl' | 'siteTimezone' | 'clickRetentionDays'>;
  log: Pick<Logger, 'warn'>;
  now: () => Date;
  gate: ReadGate;
  /** Test seam: the overall limit of one read in milliseconds. Default 10,000. */
  readLimitMs?: number;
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
  tx: Pick<DbTransaction, 'execute'>,
  linkId: number | undefined,
  query: StatsQuery,
  now: Date,
  withReferrers = true,
): Promise<Shared> {
  const zone = deps.config.siteTimezone;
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
    // The public answer has no referrers: its read does not ask for them.
    const topHosts = withReferrers
      ? await tx.execute<{
          key: string;
          n: string;
        }>(topReferrersSql(linkId, b0, t1))
      : { rows: [] };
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
  getLinkStats(
    linkId: number,
    query: StatsQuery,
    context?: ReadContext,
  ): Promise<LinkStats | undefined>;
  getOverallStats(query: StatsQuery, context?: ReadContext): Promise<OverallStats>;
  /**
   * The public subset of one link's figures, or undefined for an unknown keyword. Answers are
   * kept for 60 seconds; a kept answer runs no query and passes no gate.
   */
  getPublicLinkStats(
    keyword: string,
    query: StatsQuery,
    context?: ReadContext,
  ): Promise<PublicLinkStats | undefined>;
}

/** How long a public answer is kept, and how many are kept at most. */
export const PUBLIC_CACHE_MS = 60_000;
export const PUBLIC_CACHE_MAX = 500;

/** A bounded cache with a lifetime; the least recently used entry goes out first. */
export function createPublicCache<T>(max = PUBLIC_CACHE_MAX, lifetimeMs = PUBLIC_CACHE_MS) {
  const entries = new Map<string, { value: T; expires: number }>();
  return {
    get(key: string, now: number): T | undefined {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key);
      if (entry.expires <= now) return undefined;
      entries.set(key, entry);
      return entry.value;
    },
    set(key: string, value: T, now: number): void {
      entries.delete(key);
      entries.set(key, { value, expires: now + lifetimeMs });
      while (entries.size > max) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
    },
    get size(): number {
      return entries.size;
    },
  };
}

export interface ReadContext {
  /** The instant the request was read at; today and the hours come from it. Default: the clock. */
  now?: Date;
  /** For the log line of a read that ran over its time. */
  requestId?: string;
}

/**
 * The figure queries. Each answer is read in one read-only repeatable-read transaction with a
 * statement timeout of 5 s, behind the read gate, so the figures agree and nothing runs long.
 */
export function createFigures(deps: FiguresDeps): Figures {
  const zone = deps.config.siteTimezone;
  const cache = createPublicCache<PublicLinkStats>();

  function read<T>(
    context: ReadContext,
    work: (tx: DbTransaction, now: Date, limited: Pick<DbTransaction, 'execute'>) => Promise<T>,
    isPublic = false,
  ): Promise<T> {
    const now = context.now ?? deps.now();
    const limit = deps.readLimitMs ?? READ_LIMIT_MS;
    return deps.gate.run(
      async () => {
        try {
          return await deps.db.transaction(
            async (tx) => {
              await tx.execute(
                sql`SET LOCAL statement_timeout = ${sql.raw(`'${STATEMENT_TIMEOUT}'`)}`,
              );
              const deadline = Date.now() + limit;
              await deps.inTransaction?.(tx);
              // The whole read, about seven statements, is bounded as well: no statement starts
              // after the limit, so a slow read cannot hold its place for seven timeouts.
              const limited = {
                execute: (query: SQL) => {
                  if (Date.now() > deadline) throw readTooLong();
                  return tx.execute(query);
                },
              } as Pick<DbTransaction, 'execute'>;
              return work(tx, now, limited);
            },
            { accessMode: 'read only', isolationLevel: 'repeatable read' },
          );
        } catch (error) {
          if (isStatementTimeout(error)) {
            // The SQLSTATE only: never the query text or its parameters.
            deps.log.warn(
              { requestId: context.requestId, sqlstate: '57014' },
              t('stats.readTimeout'),
            );
            throw new ProblemError('unavailable', {
              retryAfter: 5,
              headers: { 'Retry-After': '5' },
            });
          }
          throw error;
        }
      },
      { public: isPublic },
    );
  }

  /** The part of both answers that comes from one link and the shared figures. */
  function build(
    link: LinkRecord,
    shared: Shared,
    query: StatsQuery,
    withReferrers: boolean,
  ): LinkStats | PublicLinkStats {
    const createdAt = link.createdAt.toISOString();
    const age = Math.max(0, dayNumber(shared.today) - dayNumber(dayOf(link.createdAt, zone)));
    const common = {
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
      breakdownFrom: shared.breakdownFrom,
    };
    const linkPart = {
      keyword: link.keyword,
      shortUrl: shortUrlFor(deps.config.publicUrl, link.keyword),
      url: link.url,
      title: link.title,
      createdAt,
    };
    return withReferrers
      ? { link: { id: link.id, ...linkPart }, ...common, referrers: shared.referrers }
      : { link: linkPart, ...common };
  }

  return {
    getLinkStats: (linkId, query, context = {}) =>
      read(context, async (tx, now, limited) => {
        const link = await getLinkById(tx, linkId);
        if (link === undefined) return undefined;
        const shared = await readShared(deps, limited, linkId, query, now);
        return build(link, shared, query, true) as LinkStats;
      }),
    getPublicLinkStats: async (keyword, query, context = {}) => {
      const now = context.now ?? deps.now();
      const key = JSON.stringify([keyword, query.from, query.to, query.granularity]);
      const kept = cache.get(key, now.getTime());
      if (kept !== undefined) return kept;
      const answer = await read(
        { ...context, now },
        async (tx, at, limited) => {
          const found = await findByKeyword(tx, keyword);
          if (found === undefined) return undefined;
          const link = await getLinkById(tx, found.id);
          if (link === undefined) return undefined;
          const shared = await readShared(deps, limited, link.id, query, at, false);
          return build(link, shared, query, false);
        },
        true,
      );
      if (answer !== undefined) cache.set(key, answer, now.getTime());
      return answer;
    },
    getOverallStats: (query, context = {}) =>
      read(context, async (tx, now, limited) => {
        const totals = await getLinkTotals(tx);
        const shared = await readShared(deps, limited, undefined, query, now);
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
