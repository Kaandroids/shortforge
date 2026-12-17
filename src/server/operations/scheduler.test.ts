import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogger } from '../test/capture-logger.js';
import { createScheduler, type Scheduler } from './scheduler.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('createScheduler', () => {
  let captured: ReturnType<typeof captureLogger>;
  let scheduler: Scheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    captured = captureLogger();
    scheduler = createScheduler({ log: captured.logger });
  });
  afterEach(async () => {
    const stopped = scheduler.stop(1);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    vi.useRealTimers();
  });

  const messages = (message: string) => captured.lines.filter((line) => line['msg'] === message);

  it('runs a task first after its delay, then every period from start to start', async () => {
    const run = vi.fn(() => Promise.resolve());
    scheduler.registerTask('a', DAY, 60_000, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('runs two tasks at their own first delays (60 s and 120 s)', async () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    scheduler.registerTask('first', DAY, 60_000, first);
    scheduler.registerTask('second', DAY, 120_000, second);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
  });

  it('logs a finished run with the task name and its duration, and nothing else', async () => {
    scheduler.registerTask('a', DAY, 0, () => Promise.resolve('secret-result-probe'));
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(messages('scheduler.taskDone')).toMatchObject([
      { level: 30, task: 'a', durationMs: expect.any(Number) as number },
    ]);
    expect(JSON.stringify(captured.lines)).not.toContain('secret-result-probe');
  });

  it('skips a run while the previous one is still going, and logs the overlap', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    scheduler.registerTask('slow', DAY, 0, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(run).toHaveBeenCalledTimes(1);
    expect(messages('scheduler.taskOverlap')).toMatchObject([{ level: 40, task: 'slow' }]);
    release();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('logs a throwing task at error with its name; the other task and later runs still go', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('boom')));
    const other = vi.fn(() => Promise.resolve());
    scheduler.registerTask('failing', DAY, 10, failing);
    scheduler.registerTask('other', DAY, 20, other);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(20);
    expect(other).toHaveBeenCalledTimes(1);
    expect(messages('scheduler.taskFailed')).toMatchObject([
      { level: 50, task: 'failing', err: { type: 'Error' } },
    ]);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('logs a task that throws before returning a promise', async () => {
    const run = vi.fn(() => {
      throw new Error('boom');
    });
    scheduler.registerTask('sync', DAY, 0, run);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(messages('scheduler.taskFailed')).toMatchObject([{ level: 50, task: 'sync' }]);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(run).toHaveBeenCalledTimes(2);
    expect(messages('scheduler.taskOverlap')).toEqual([]);
  });

  it('stop clears the timers so nothing runs afterwards', async () => {
    const run = vi.fn(() => Promise.resolve());
    scheduler.registerTask('a', DAY, 1000, run);
    scheduler.start();
    await scheduler.stop();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop aborts the signal of a running task and waits for it to finish', async () => {
    let seen: AbortSignal | undefined;
    let finished = false;
    scheduler.registerTask('a', DAY, 0, (signal) => {
      seen = signal;
      return new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          finished = true;
          resolve();
        });
      });
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen?.aborted).toBe(false);
    await scheduler.stop(2000);
    expect(seen?.aborted).toBe(true);
    expect(finished).toBe(true);
  });

  it('stop resolves within its timeout although a task never ends', async () => {
    scheduler.registerTask('stuck', DAY, 0, () => new Promise<void>(() => undefined));
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    let resolved = false;
    void scheduler.stop(2000).then(() => (resolved = true));
    await vi.advanceTimersByTimeAsync(1999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
  });

  it('refuses a duplicate name, a short period, a negative delay and a task after start', () => {
    scheduler.registerTask('a', DAY, 0, () => Promise.resolve());
    expect(() => scheduler.registerTask('a', DAY, 0, () => Promise.resolve())).toThrow();
    expect(() => scheduler.registerTask('b', 999, 0, () => Promise.resolve())).toThrow();
    expect(() => scheduler.registerTask('c', DAY, -1, () => Promise.resolve())).toThrow();
    scheduler.start();
    expect(() => scheduler.registerTask('d', DAY, 0, () => Promise.resolve())).toThrow();
  });

  it('unrefs every timer it arms, so it never keeps the process alive', () => {
    const unref = vi.fn();
    const armed: unknown[] = [];
    const timers = {
      setTimeout: ((fn: () => void, ms: number) => {
        const timer = { unref, ms, fn };
        armed.push(timer);
        return timer;
      }) as unknown as typeof setTimeout,
      clearTimeout: (() => undefined) as typeof clearTimeout,
    };
    const own = createScheduler({ log: captured.logger, timers });
    own.registerTask('a', DAY, 5, () => Promise.resolve());
    own.registerTask('b', DAY, 6, () => new Promise<void>(() => undefined));
    own.start();
    expect(armed).toHaveLength(2);
    expect(unref).toHaveBeenCalledTimes(2);
    // A fired timer arms the next one, also unreferenced; stop's own wait is too.
    (armed[1] as { fn: () => void }).fn();
    expect(armed).toHaveLength(3);
    void own.stop(10);
    expect(armed).toHaveLength(4);
    expect(unref).toHaveBeenCalledTimes(4);
  });
});
