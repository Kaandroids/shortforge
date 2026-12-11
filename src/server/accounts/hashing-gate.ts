import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';

export interface HashingGate {
  /** Runs `work` when a slot is free, else after the earlier waiters; 503 when the queue is full. */
  run<T>(work: () => Promise<T>): Promise<T>;
  stats(): { running: number; waiting: number; peak: number };
}

/**
 * At most `concurrency` operations run at once and at most `queue` wait, in arrival order. One
 * lane: serving some callers first would make the waiting time tell whether a username exists.
 */
export function createHashingGate(spec: { concurrency: number; queue: number }): HashingGate {
  let running = 0;
  let peak = 0;
  const waiting: (() => void)[] = [];

  function release(): void {
    const next = waiting.shift();
    if (next === undefined) {
      running -= 1;
      return;
    }
    // The slot passes to the next waiter without being freed, so `running` stays at its level.
    next();
  }

  return {
    async run<T>(work: () => Promise<T>): Promise<T> {
      if (running >= spec.concurrency) {
        if (waiting.length >= spec.queue) throw problem.unavailable(t('accounts.busy'));
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else {
        running += 1;
      }
      peak = Math.max(peak, running);
      try {
        return await work();
      } finally {
        release();
      }
    },
    stats: () => ({ running, waiting: waiting.length, peak }),
  };
}
