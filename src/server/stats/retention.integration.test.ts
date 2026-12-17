import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLinks } from '../links/index.js';
import { runMigrations, setLogger, type Db } from '../operations/index.js';
import { captureLogger } from '../test/capture-logger.js';
import { testConfig } from '../test/config.js';
import { createTestDatabase, skipWithoutDatabase, type TestDatabase } from '../test/database.js';
import { expectNoTrace } from '../test/stats.js';
import { createStats, runRetention, type Stats } from './index.js';

const actor = { id: 'operator', username: 'operator' };
const NOW = new Date('2026-06-30T12:00:00.000Z');
const DAY = 86_400_000;
const CUTOFF = new Date(NOW.getTime() - 30 * DAY);

describe.skipIf(skipWithoutDatabase)('retention and historical days against PostgreSQL', () => {
  let testDb: TestDatabase;
  let db: Db;
  let stats: Stats;
  let captured: ReturnType<typeof captureLogger>;
  let nextKeyword = 0;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = testDb.database.db;
    setLogger(captureLogger().logger);
    await runMigrations(testDb.database.pool, { log: captureLogger().logger });
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM links`);
    captured = captureLogger();
    stats = createStats({
      db,
      config: testConfig({ SITE_TIMEZONE: 'Europe/Berlin' }),
      log: captured.logger,
      countries: { country: () => null },
      now: () => NOW,
    });
  });

  async function link(): Promise<number> {
    nextKeyword += 1;
    const created = await createLinks({
      db,
      config: testConfig(),
      fetchTitle: () => Promise.resolve(null),
    }).createLink(
      { url: `https://example.test/${nextKeyword}`, keyword: `r${nextKeyword}` },
      { actor },
    );
    return created.link.id;
  }
  const query = async <T extends object>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await testDb.database.pool.query<T>(text, values)).rows;
  const eventTimes = async (linkId: number) =>
    (
      await query<{ occurred_at: Date }>(
        'SELECT occurred_at FROM click_events WHERE link_id = $1 ORDER BY occurred_at',
        [linkId],
      )
    ).map((row) => row.occurred_at.getTime());
  const insertEvents = (linkId: number, times: Date[]) =>
    query(
      `INSERT INTO click_events (link_id, occurred_at)
       SELECT $1, t FROM unnest($2::timestamptz[]) AS t`,
      [linkId, times.map((time) => time.toISOString())],
    );
  const total = async (linkId: number) =>
    Number(
      (
        await query<{ click_count: string }>('SELECT click_count FROM links WHERE id = $1', [
          linkId,
        ])
      )[0]?.click_count,
    );
  const dailyRows = (linkId: number) =>
    query<{ day: string; count: number }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, count FROM click_daily WHERE link_id = $1 ORDER BY day`,
      [linkId],
    );

  type Hook = (text: string) => void;
  /** Runs `fn` and answers the text of every statement sent through the pool or its clients. */
  async function statementsOf(fn: () => Promise<unknown>, onResolved?: Hook): Promise<string[]> {
    const pool = testDb.database.pool as unknown as {
      query: (...args: unknown[]) => Promise<unknown>;
      connect: (...args: unknown[]) => Promise<{ query: (...args: unknown[]) => Promise<unknown> }>;
    };
    const seen: string[] = [];
    const textOf = (args: unknown[]) => {
      const first = args[0];
      return typeof first === 'string' ? first : ((first as { text?: string }).text ?? '');
    };
    const wrap = (target: { query: (...args: unknown[]) => Promise<unknown> }) => {
      const original = target.query.bind(target);
      target.query = async (...args: unknown[]) => {
        const text = textOf(args);
        seen.push(text);
        const result = await original(...args);
        onResolved?.(text);
        return result;
      };
      return () => {
        target.query = original;
      };
    };
    const undo = [wrap(pool)];
    const originalConnect = pool.connect.bind(pool);
    pool.connect = async (...args: unknown[]) => {
      // The pool's own query uses the callback form; it is counted through `pool.query`.
      if (typeof args[0] === 'function') return originalConnect(...args);
      const client = await originalConnect(...args);
      undo.push(wrap(client));
      return client;
    };
    try {
      await fn();
    } finally {
      pool.connect = originalConnect;
      for (const restore of undo.reverse()) restore();
    }
    return seen;
  }
  const inserts = (statements: string[]) =>
    statements.filter((text) => /^\s*insert into "click_daily"/i.test(text));
  const options = (extra: object = {}) => ({
    retentionDays: 30,
    now: NOW,
    log: captured.logger,
    ...extra,
  });

  describe('runRetention', () => {
    it('deletes only events older than the cut-off: 1 ms before goes, the cut-off and 1 ms after stay', async () => {
      const id = await link();
      await insertEvents(id, [
        new Date(CUTOFF.getTime() - 1),
        CUTOFF,
        new Date(CUTOFF.getTime() + 1),
      ]);
      expect(await runRetention(db, options())).toBe(1);
      expect(await eventTimes(id)).toEqual([CUTOFF.getTime(), CUTOFF.getTime() + 1]);
    });

    it('works across batches and leaves the daily counts and totals alone', async () => {
      const id = await link();
      const other = await link();
      await stats.recordHistoricalDays(id, [{ day: '2026-01-01', count: 25_000 }]);
      const old = Array.from({ length: 25_000 }, (_, i) => new Date(CUTOFF.getTime() - 1000 - i));
      await insertEvents(id, old);
      await insertEvents(other, [NOW]);
      let deleted = 0;
      const statements = await statementsOf(async () => {
        deleted = await runRetention(db, options({ pauseMs: 0 }));
      });
      expect(deleted).toBe(25_000);
      expect(statements.filter((text) => /^\s*delete from click_events/i.test(text))).toHaveLength(
        3,
      );
      expect(await eventTimes(id)).toEqual([]);
      expect(await eventTimes(other)).toEqual([NOW.getTime()]);
      expect(await dailyRows(id)).toEqual([{ day: '2026-01-01', count: 25_000 }]);
      expect(await total(id)).toBe(25_000);
      const done = captured.lines.filter((line) => line['msg'] === 'retention.done');
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ level: 30, deleted: 25_000, retentionDays: 30 });
      expect(done[0]?.['durationMs']).toEqual(expect.any(Number));
    });

    it('deletes exactly one full batch without looping forever', async () => {
      const id = await link();
      await insertEvents(
        id,
        Array.from({ length: 10_000 }, (_, i) => new Date(CUTOFF.getTime() - 1000 - i)),
      );
      expect(await runRetention(db, options())).toBe(10_000);
      expect(await eventTimes(id)).toEqual([]);
    });

    it('deletes nothing with retention 0, whatever the age, and logs only at debug', async () => {
      const id = await link();
      await insertEvents(id, [new Date('2001-01-01T00:00:00Z')]);
      expect(await runRetention(db, options({ retentionDays: 0 }))).toBe(0);
      expect(await eventTimes(id)).toHaveLength(1);
      expect(captured.lines.filter((line) => line['level'] === 30)).toEqual([]);
      const off = captured.lines.filter((line) => line['msg'] === 'retention.off');
      expect(off).toHaveLength(1);
      expect(off[0]).toMatchObject({ level: 20 });
    });

    it('does nothing and does not fail on a second run', async () => {
      const id = await link();
      await insertEvents(id, [new Date(CUTOFF.getTime() - 5), NOW]);
      expect(await runRetention(db, options())).toBe(1);
      expect(await runRetention(db, options())).toBe(0);
      expect(await eventTimes(id)).toEqual([NOW.getTime()]);
      const done = captured.lines.filter((line) => line['msg'] === 'retention.done');
      expect(done.map((line) => line['deleted'])).toEqual([1, 0]);
    });

    it('stops between batches when the signal is aborted, keeping what was deleted', async () => {
      const id = await link();
      await insertEvents(
        id,
        Array.from({ length: 25_000 }, (_, i) => new Date(CUTOFF.getTime() - 1000 - i)),
      );
      const controller = new AbortController();
      let seen = 0;
      let deleted = -1;
      await statementsOf(
        async () => {
          deleted = await runRetention(db, options({ signal: controller.signal }));
        },
        (text) => {
          if (/^\s*delete from click_events/i.test(text) && (seen += 1) === 1) controller.abort();
        },
      );
      expect(deleted).toBe(10_000);
      expect(await eventTimes(id)).toHaveLength(15_000);
      const done = captured.lines.filter((line) => line['msg'] === 'retention.done');
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ deleted: 10_000 });
    });

    it('does not start when the signal is already aborted', async () => {
      const id = await link();
      await insertEvents(id, [new Date(CUTOFF.getTime() - 1000)]);
      const controller = new AbortController();
      controller.abort();
      expect(await runRetention(db, options({ signal: controller.signal }))).toBe(0);
      expect(await eventTimes(id)).toHaveLength(1);
    });

    it('pauses between batches and not after the last', async () => {
      const id = await link();
      await insertEvents(
        id,
        Array.from({ length: 20_001 }, (_, i) => new Date(CUTOFF.getTime() - 1000 - i)),
      );
      const started = Date.now();
      expect(await runRetention(db, options({ pauseMs: 60 }))).toBe(20_001);
      // Two pauses, after the first and the second full batch.
      expect(Date.now() - started).toBeGreaterThanOrEqual(110);
    });

    it('throws a TypeError when the cut-off is not a valid date', async () => {
      for (const retentionDays of [1e12, 1e9, Number.MAX_SAFE_INTEGER]) {
        await expect(runRetention(db, options({ retentionDays }))).rejects.toThrow(TypeError);
      }
      expect(captured.lines.filter((line) => line['msg'] === 'retention.done')).toEqual([]);
    });

    it('uses the clock when no time is given', async () => {
      const id = await link();
      await insertEvents(id, [new Date(Date.now() - 31 * DAY), new Date()]);
      expect(await runRetention(db, { retentionDays: 30, log: captured.logger })).toBe(1);
      expect(await eventTimes(id)).toHaveLength(1);
    });

    it('rejects a negative or fractional period without a query', async () => {
      await expect(runRetention(db, options({ retentionDays: -1 }))).rejects.toThrow(TypeError);
      await expect(runRetention(db, options({ retentionDays: 1.5 }))).rejects.toThrow(TypeError);
    });

    it('lets a database error propagate', async () => {
      await expect(
        runRetention(
          { execute: () => Promise.reject(new Error('down')) } as unknown as Db,
          options(),
        ),
      ).rejects.toThrow('down');
    });

    it('logs counts and the period only', async () => {
      const id = await link();
      await insertEvents(id, [new Date(CUTOFF.getTime() - 5)]);
      await runRetention(db, options());
      const line = captured.lines.find((entry) => entry['msg'] === 'retention.done');
      expect(line).toMatchObject({ deleted: 1, retentionDays: 30 });
      expect(Object.keys(line ?? {})).not.toContain('url');
      await expectNoTrace(db, captured.lines, ['203.0.113.7', 'SecretAgentToken']);
    });
  });

  describe('recordHistoricalDays', () => {
    it('adds to an existing day, creates new ones and raises the total once by the sum', async () => {
      const id = await link();
      await stats.recordClick(id, noFields(), { occurredAt: new Date('2026-03-10T12:00:00Z') });
      const ok = await stats.recordHistoricalDays(id, [
        { day: '2026-03-10', count: 4 },
        { day: '2026-03-09', count: 6 },
      ]);
      expect(ok).toBe(true);
      expect(await dailyRows(id)).toEqual([
        { day: '2026-03-09', count: 6 },
        { day: '2026-03-10', count: 5 },
      ]);
      expect(await total(id)).toBe(11);
    });

    it('adds up with live clicks of the same day, imported first or last', async () => {
      const id = await link();
      await stats.recordHistoricalDays(id, [{ day: '2026-03-10', count: 3 }]);
      await stats.recordClick(id, noFields(), { occurredAt: new Date('2026-03-10T09:00:00Z') });
      await stats.recordHistoricalDays(id, [{ day: '2026-03-10', count: 2 }]);
      expect(await dailyRows(id)).toEqual([{ day: '2026-03-10', count: 6 }]);
      expect(await total(id)).toBe(6);
    });

    it('merges two entries of one day and writes more than one statement of rows', async () => {
      const id = await link();
      const many = Array.from({ length: 2500 }, (_, i) => ({
        day: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10),
        count: 2,
      }));
      const statements = await statementsOf(() =>
        stats.recordHistoricalDays(id, [
          { day: '1999-12-31', count: 1 },
          { day: '1999-12-31', count: 2 },
          ...many,
        ]),
      );
      expect(inserts(statements)).toHaveLength(3);
      const rows = await dailyRows(id);
      expect(rows).toHaveLength(2501);
      expect(rows[0]).toEqual({ day: '1999-12-31', count: 3 });
      expect(await total(id)).toBe(5003);
    });

    it('answers true without a query for an empty list', async () => {
      const id = await link();
      let answer: boolean | undefined;
      const statements = await statementsOf(async () => {
        answer = await stats.recordHistoricalDays(id, []);
      });
      expect(answer).toBe(true);
      expect(statements).toEqual([]);
      expect(await total(id)).toBe(0);
    });

    it('refuses a bad day or count before any query and names no value', async () => {
      const id = await link();
      const bad: { day: string; count: number }[] = [
        { day: '2026-02-30', count: 1 },
        { day: '2026-2-3', count: 1 },
        { day: '1969-12-31', count: 1 },
        { day: '2026-03-01', count: 0 },
        { day: '2026-03-01', count: -1 },
        { day: '2026-03-01', count: 1.5 },
        { day: '2026-03-01', count: 2_147_483_648 },
      ];
      const statements = await statementsOf(async () => {
        for (const entry of bad) {
          const failure = await stats
            .recordHistoricalDays(id, [{ day: '2026-03-02', count: 1 }, entry])
            .catch((error: unknown) => error);
          expect(failure).toBeInstanceOf(TypeError);
          expect((failure as Error).message).not.toContain(entry.day);
        }
        await expect(
          stats.recordHistoricalDays(id, [
            { day: '2026-03-05', count: 2_147_483_647 },
            { day: '2026-03-05', count: 1 },
          ]),
        ).rejects.toThrow(TypeError);
      });
      expect(statements).toEqual([]);
      expect(
        await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 2_147_483_647 }]),
      ).toBe(true);
      expect(await dailyRows(id)).toEqual([{ day: '2026-03-01', count: 2_147_483_647 }]);
    });

    it('surfaces an integer overflow of a day as a database error and writes nothing', async () => {
      const id = await link();
      await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 2_147_483_647 }]);
      const failure = await stats
        .recordHistoricalDays(id, [
          { day: '2026-03-02', count: 5 },
          { day: '2026-03-01', count: 1 },
        ])
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).toMatch(
        /22003|out of range/,
      );
      expect(await dailyRows(id)).toEqual([{ day: '2026-03-01', count: 2_147_483_647 }]);
      expect(await total(id)).toBe(2_147_483_647);
    });

    it('answers false and writes nothing for a link that does not exist', async () => {
      const id = await link();
      await db.execute(sql`DELETE FROM links WHERE id = ${id}`);
      expect(await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 1 }])).toBe(false);
      const rows = await query<{ n: number }>('SELECT count(*)::int AS n FROM click_daily');
      expect(rows[0]?.n).toBe(0);
    });

    it('writes nothing when the transaction of its own fails midway', async () => {
      const id = await link();
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION sf_refuse_day() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql`);
      await db.execute(
        sql`CREATE TRIGGER sf_refuse_day BEFORE INSERT ON click_daily
            FOR EACH ROW EXECUTE FUNCTION sf_refuse_day()`,
      );
      try {
        await expect(
          stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 3 }]),
        ).rejects.toThrow();
      } finally {
        await db.execute(sql`DROP TRIGGER sf_refuse_day ON click_daily`);
      }
      expect(await total(id)).toBe(0);
      expect(await dailyRows(id)).toEqual([]);
    });

    it('uses the caller transaction: visible inside, gone after a rollback, kept after a commit', async () => {
      const id = await link();
      class Rollback extends Error {}
      await expect(
        db.transaction(async (tx) => {
          expect(
            await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 3 }], { tx }),
          ).toBe(true);
          const inside = await tx.execute(sql`SELECT count(*)::int AS n FROM click_daily`);
          expect(inside.rows[0]).toEqual({ n: 1 });
          throw new Rollback();
        }),
      ).rejects.toBeInstanceOf(Rollback);
      expect(await total(id)).toBe(0);
      expect(await dailyRows(id)).toEqual([]);
      await db.transaction((tx) =>
        stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 3 }], { tx }),
      );
      expect(await total(id)).toBe(3);
    });

    it('issues no BEGIN or COMMIT on the caller transaction', async () => {
      const id = await link();
      const statements: string[] = [];
      await db.transaction(async (tx) => {
        const client = (
          tx as unknown as { session: { client: { query: (...args: unknown[]) => unknown } } }
        ).session.client;
        const original = client.query.bind(client);
        client.query = (...args: unknown[]) => {
          const first = args[0];
          statements.push(
            typeof first === 'string' ? first : ((first as { text?: string }).text ?? ''),
          );
          return original(...args);
        };
        try {
          await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 3 }], { tx });
        } finally {
          client.query = original;
        }
      });
      expect(statements.length).toBeGreaterThan(0);
      expect(
        statements.filter((text) => /^\s*(begin|commit|rollback|savepoint)/i.test(text)),
      ).toEqual([]);
    });

    it('stores no events and logs nothing', async () => {
      const id = await link();
      await stats.recordHistoricalDays(id, [{ day: '2026-03-01', count: 3 }]);
      expect(await eventTimes(id)).toEqual([]);
      expect(captured.lines).toEqual([]);
    });
  });
});

function noFields() {
  return { country: null, referrerHost: null, browser: null, os: null, device: null };
}
