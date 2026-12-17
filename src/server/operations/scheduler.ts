import { t } from '../../shared/strings.js';
import type { Logger } from './logger.js';

export type TaskRun = (signal: AbortSignal) => Promise<unknown>;

export interface ScheduledTask {
  name: string;
  everyMs: number;
  firstDelayMs: number;
  run: TaskRun;
}

export interface Scheduler {
  registerTask(name: string, everyMs: number, firstDelayMs: number, run: TaskRun): void;
  start(): void;
  /** Clears the timers, aborts the runs and waits for them up to `timeoutMs`; never throws. */
  stop(timeoutMs?: number): Promise<void>;
}

export interface SchedulerDeps {
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Test seam. Default: the global timers. */
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  now?: () => number;
}

const MIN_EVERY_MS = 1000;
const DEFAULT_STOP_MS = 2000;

/**
 * An in-process scheduler for periodic tasks. A task runs first after its delay, then every
 * period measured from start to start; a run never overlaps the previous one. It assumes one
 * process per database: no lock is taken, so tasks must be safe to repeat.
 */
export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { log } = deps;
  const timers = deps.timers ?? { setTimeout, clearTimeout };
  const now = deps.now ?? Date.now;
  const tasks: ScheduledTask[] = [];
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let started = false;
  let stopped = false;

  function arm(task: ScheduledTask, delayMs: number): void {
    const timer = timers.setTimeout(() => fire(task), delayMs);
    timer.unref();
    pending.set(task.name, timer);
  }

  function fire(task: ScheduledTask): void {
    if (stopped) return;
    arm(task, task.everyMs);
    if (running.has(task.name)) {
      log.warn({ task: task.name }, t('scheduler.taskOverlap'));
      return;
    }
    const controller = new AbortController();
    const begun = now();
    const done = (async () => {
      // Yield first, so that `running` is set before a synchronous throw reaches `finally`.
      await Promise.resolve();
      try {
        await task.run(controller.signal);
        log.info({ task: task.name, durationMs: now() - begun }, t('scheduler.taskDone'));
      } catch (err) {
        log.error({ task: task.name, err }, t('scheduler.taskFailed'));
      } finally {
        running.delete(task.name);
      }
    })();
    running.set(task.name, { controller, done });
  }

  return {
    registerTask(name, everyMs, firstDelayMs, run) {
      if (started) throw new Error('tasks cannot be registered after the scheduler started');
      if (tasks.some((task) => task.name === name)) {
        throw new Error(`task ${name} is registered twice`);
      }
      if (!Number.isFinite(everyMs) || everyMs < MIN_EVERY_MS) {
        throw new RangeError('everyMs must be at least 1000');
      }
      if (!Number.isFinite(firstDelayMs) || firstDelayMs < 0) {
        throw new RangeError('firstDelayMs must be 0 or more');
      }
      tasks.push({ name, everyMs, firstDelayMs, run });
    },

    start() {
      if (started) return;
      started = true;
      for (const task of tasks) arm(task, task.firstDelayMs);
    },

    async stop(timeoutMs = DEFAULT_STOP_MS) {
      stopped = true;
      for (const timer of pending.values()) timers.clearTimeout(timer);
      pending.clear();
      const runs = [...running.values()];
      for (const run of runs) run.controller.abort();
      if (runs.length === 0) return;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((resolve) => {
        giveUp = timers.setTimeout(resolve, timeoutMs);
        giveUp.unref();
      });
      try {
        await Promise.race([Promise.allSettled(runs.map((run) => run.done)), limit]);
      } finally {
        if (giveUp !== undefined) timers.clearTimeout(giveUp);
      }
    },
  };
}
