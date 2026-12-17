import { t } from '../../shared/strings.js';
import type { ClickFields } from '../stats/index.js';
import type { Logger } from '../operations/index.js';
import { createWindowedCount, type WindowedCount } from './windowed-count.js';

/** One click to write: nothing of the request but the coarse fields. */
export interface ClickJob {
  linkId: number;
  keyword: string;
  occurredAt: Date;
  fields: ClickFields;
}

export type DropReason = 'full' | 'limit' | 'shutdown';

export interface ClickWriterDeps {
  /** Writes one job in a transaction of its own; false when the link no longer exists. */
  record: (job: ClickJob) => Promise<boolean>;
  log: Pick<Logger, 'warn' | 'error'>;
  maxConcurrent: number;
  maxQueued: number;
  /** Test seam: how long drops are collected before they are logged. Default: one minute. */
  dropWindowMs?: number;
}

export interface ClickWriter {
  /** True when a job given now would run or wait, so that nothing needs deriving for a drop. */
  hasRoom(): boolean;
  /** Runs the job when a slot is free, queues it when there is room, else drops it as `full`. */
  enqueue(job: ClickJob): void;
  /** Counts a click that was not queued (`limit`, or `full` found by the caller). */
  drop(reason: DropReason): void;
  /** Refuses new jobs, waits up to `timeoutMs` for the rest, then drops what is left. */
  drain(timeoutMs: number): Promise<void>;
  /** Resolves when no job is waiting or being written. */
  idle(): Promise<void>;
}

/**
 * The bounded click writer of ADR 0028: at most `maxConcurrent` writes at once, at most
 * `maxQueued` jobs waiting in arrival order, one transaction per job, no retry. A failure is
 * logged with the keyword and link id only. Drops are counted per reason and logged as one
 * warning per window and reason.
 */
export function createClickWriter(deps: ClickWriterDeps): ClickWriter {
  const queue: ClickJob[] = [];
  let running = 0;
  let closed = false;
  let idleWaiters: (() => void)[] = [];

  const counters = new Map<DropReason, WindowedCount>();
  const counter = (reason: DropReason): WindowedCount => {
    let known = counters.get(reason);
    if (known === undefined) {
      known = createWindowedCount(
        (dropped) => deps.log.warn({ dropped, reason }, t('redirect.clickDropped')),
        deps.dropWindowMs,
      );
      counters.set(reason, known);
    }
    return known;
  };

  const settleIdle = (): void => {
    if (running > 0 || queue.length > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const pump = (): void => {
    while (running < deps.maxConcurrent) {
      const job = queue.shift();
      if (job === undefined) break;
      start(job);
    }
    settleIdle();
  };

  const start = (job: ClickJob): void => {
    running += 1;
    void (async () => deps.record(job))()
      .catch((err: unknown) => {
        deps.log.error(
          { keyword: job.keyword, linkId: job.linkId, err },
          t('redirect.clickFailed'),
        );
      })
      .finally(() => {
        running -= 1;
        pump();
      });
  };

  const hasRoom = (): boolean =>
    !closed && (running < deps.maxConcurrent || queue.length < deps.maxQueued);

  return {
    hasRoom,
    enqueue(job) {
      if (closed) {
        this.drop('shutdown');
      } else if (running < deps.maxConcurrent) {
        start(job);
      } else if (queue.length < deps.maxQueued) {
        queue.push(job);
      } else {
        counter('full').add();
      }
    },
    drop(reason) {
      if (closed) {
        // The process is about to stop: a timer might never fire, so say it now.
        deps.log.warn({ dropped: 1, reason: 'shutdown' }, t('redirect.clickDropped'));
        return;
      }
      counter(reason).add();
    },
    async drain(timeoutMs) {
      closed = true;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      });
      const finished = this.idle().then(() => false);
      const late = await Promise.race([finished, timedOut]);
      clearTimeout(timer);
      if (late) {
        const left = queue.length + running;
        queue.length = 0;
        if (left > 0) {
          deps.log.warn({ dropped: left, reason: 'shutdown' }, t('redirect.clickDropped'));
        }
      }
      // What was counted earlier is reported now: the process is about to stop.
      for (const pending of counters.values()) pending.flush();
    },
    idle() {
      if (running === 0 && queue.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        idleWaiters.push(resolve);
      });
    },
  };
}
