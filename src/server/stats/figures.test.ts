import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import { createReadGate } from './figures.js';

/** A piece of work that ends when `finish` is called. */
function pending() {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { done, finish };
}

describe('the read gate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lets two reads run at once and holds the third', async () => {
    const gate = createReadGate(2, 1000);
    const started: number[] = [];
    const jobs = [pending(), pending(), pending()];
    const runs = jobs.map((job, i) =>
      gate.run(async () => {
        started.push(i);
        await job.done;
        return i;
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([0, 1]);
    jobs[0]?.finish();
    await vi.advanceTimersByTimeAsync(500);
    expect(started).toEqual([0, 1, 2]);
    jobs[1]?.finish();
    jobs[2]?.finish();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
  });

  it('refuses a read that cannot start within the wait, with Retry-After 5', async () => {
    const gate = createReadGate(2, 1000);
    const hold = pending();
    const busy = [gate.run(() => hold.done), gate.run(() => hold.done)];
    const refused = gate.run(() => Promise.resolve('never'));
    const outcome = refused.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await outcome;
    expect(error).toBeInstanceOf(ProblemError);
    expect(error).toMatchObject({ status: 503, retryAfter: 5, headers: { 'Retry-After': '5' } });
    hold.finish();
    await Promise.all(busy);
  });

  it('frees the place when the work fails, and does not count a refused read', async () => {
    const gate = createReadGate(1, 1000);
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    const hold = pending();
    const first = gate.run(() => hold.done);
    const refused = gate.run(() => Promise.resolve()).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await refused).toBeInstanceOf(ProblemError);
    hold.finish();
    await first;
    // The refused read left no trace: the place is free and nobody waits.
    expect(await gate.run(() => Promise.resolve('ok'))).toBe('ok');
  });

  it('starts several waiters in the order they arrived', async () => {
    const gate = createReadGate(1, 1000);
    const order: number[] = [];
    const first = pending();
    const running = gate.run(() => first.done);
    const jobs = [0, 1, 2].map((i) => {
      const job = pending();
      const run = gate.run(async () => {
        order.push(i);
        await job.done;
      });
      return { job, run };
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(order).toEqual([]);
    first.finish();
    await running;
    for (const { job, run } of jobs) {
      await vi.advanceTimersByTimeAsync(10);
      job.finish();
      await run;
    }
    expect(order).toEqual([0, 1, 2]);
  });
});
