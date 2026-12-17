import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import { createPublicCache, createReadGate } from './figures.js';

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

describe('the read gate shares', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lets public reads hold one place only, so an admin read always finds one', async () => {
    const gate = createReadGate(2, 1000, 1, 50);
    const hold = pending();
    const started: string[] = [];
    const run = (name: string, isPublic: boolean) =>
      gate.run(
        async () => {
          started.push(name);
          await hold.done;
        },
        { public: isPublic },
      );
    const jobs = [run('p1', true), run('p2', true), run('a1', false)];
    await vi.advanceTimersByTimeAsync(10);
    // The second public read waits although a place is free; the admin read behind it does not.
    expect(started).toEqual(['p1', 'a1']);
    hold.finish();
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all(jobs);
    expect(started).toEqual(['p1', 'a1', 'p2']);
  });

  it('refuses a public read that waits too long for its share, with a free place left', async () => {
    const gate = createReadGate(2, 1000, 1, 50);
    const hold = pending();
    const first = gate.run(() => hold.done, { public: true });
    const refused = gate.run(() => Promise.resolve(), { public: true }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await refused).toBeInstanceOf(ProblemError);
    hold.finish();
    await first;
  });

  it('refuses at once when the waiting list is full', async () => {
    const gate = createReadGate(1, 1000, 1, 3);
    const hold = pending();
    const running = gate.run(() => hold.done);
    const waiting = [1, 2, 3].map(() => gate.run(() => Promise.resolve('done')));
    const refused = await gate.run(() => Promise.resolve('never')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ProblemError);
    expect((refused as ProblemError).headers).toEqual({ 'Retry-After': '5' });
    hold.finish();
    await running;
    expect(await Promise.all(waiting)).toEqual(['done', 'done', 'done']);
  });
});

describe('the public answer cache', () => {
  it('keeps a value for its lifetime and no longer', () => {
    const cache = createPublicCache<string>(500, 60_000);
    cache.set('a', 'one', 1000);
    expect(cache.get('a', 60_999)).toBe('one');
    expect(cache.get('a', 61_000)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('keeps at most `max` values and drops the least recently used first', () => {
    const cache = createPublicCache<number>(3, 60_000);
    cache.set('a', 1, 0);
    cache.set('b', 2, 0);
    cache.set('c', 3, 0);
    expect(cache.get('a', 1)).toBe(1);
    cache.set('d', 4, 1);
    expect(cache.size).toBe(3);
    expect(cache.get('b', 2)).toBeUndefined();
    expect([cache.get('a', 2), cache.get('c', 2), cache.get('d', 2)]).toEqual([1, 3, 4]);
  });

  it('holds 500 entries by default', () => {
    const cache = createPublicCache<number>();
    for (let i = 0; i < 600; i++) cache.set(`k${i}`, i, 0);
    expect(cache.size).toBe(500);
    expect(cache.get('k99', 1)).toBeUndefined();
    expect(cache.get('k100', 1)).toBe(100);
  });
});
