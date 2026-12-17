import { sql } from 'drizzle-orm';
import { t } from '../../shared/strings.js';
import type { Db, Logger } from '../operations/index.js';

const DAY_MS = 86_400_000;
const BATCH = 10_000;

export interface RetentionOptions {
  /** Whole days an event is kept; 0 keeps events forever. */
  retentionDays: number;
  /** Test seam. Default: the current time. */
  now?: Date;
  /** Stops the run between two batches. */
  signal?: AbortSignal;
  /** Pause between two batches, in milliseconds, so other work gets the database. Default 25. */
  pauseMs?: number;
  log: Pick<Logger, 'info' | 'debug'>;
}

/**
 * Deletes the click events older than `retentionDays` days, 10,000 at a time, each batch in a
 * statement that commits by itself. Daily counts and link totals are never touched. Answers the
 * number of events deleted; an error propagates to the caller.
 */
export async function runRetention(db: Db, options: RetentionOptions): Promise<number> {
  const { retentionDays, log } = options;
  if (retentionDays === 0) {
    log.debug({ retentionDays }, t('stats.retentionOff'));
    return 0;
  }
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 0) {
    throw new TypeError('retentionDays must be a whole number of 0 or more');
  }
  const started = Date.now();
  const cutoff = new Date((options.now ?? new Date()).getTime() - retentionDays * DAY_MS);
  if (Number.isNaN(cutoff.getTime()) || cutoff.getUTCFullYear() < 1) {
    throw new TypeError('retentionDays is too large: the cut-off is not a valid date');
  }
  const pauseMs = options.pauseMs ?? 25;
  let deleted = 0;
  while (options.signal?.aborted !== true) {
    const result = await db.execute(
      sql`DELETE FROM click_events WHERE id IN
            (SELECT id FROM click_events WHERE occurred_at < ${cutoff.toISOString()}::timestamptz
             LIMIT ${BATCH})`,
    );
    const count = result.rowCount ?? 0;
    deleted += count;
    if (count < BATCH) break;
    await pause(pauseMs, options.signal);
  }
  log.info({ deleted, retentionDays, durationMs: Date.now() - started }, t('stats.retentionDone'));
  return deleted;
}

/** Waits `ms`, or less when the signal is aborted meanwhile. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0 || signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
