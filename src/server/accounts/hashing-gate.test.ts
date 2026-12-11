import { describe, expect, it } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import { createHashingGate } from './hashing-gate.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise((done) => setImmediate(done));

describe('createHashingGate', () => {
  it('never runs more than the concurrency, with 10 slow jobs', async () => {
    const gate = createHashingGate({ concurrency: 2, queue: 32 });
    let active = 0;
    let highest = 0;
    const jobs = Array.from({ length: 10 }, () =>
      gate.run(async () => {
        active += 1;
        highest = Math.max(highest, active);
        await new Promise((done) => setTimeout(done, 5));
        active -= 1;
      }),
    );
    await Promise.all(jobs);
    expect(highest).toBe(2);
    expect(gate.stats()).toEqual({ running: 0, waiting: 0, peak: 2 });
  });

  it('starts waiting jobs in arrival order', async () => {
    const gate = createHashingGate({ concurrency: 1, queue: 8 });
    const started: number[] = [];
    const first = deferred();
    const jobs = [0, 1, 2, 3].map((n) =>
      gate.run(async () => {
        started.push(n);
        if (n === 0) await first.promise;
      }),
    );
    await tick();
    expect(started).toEqual([0]);
    first.resolve();
    await Promise.all(jobs);
    expect(started).toEqual([0, 1, 2, 3]);
  });

  it('answers 503 to the 33rd waiter and recovers afterwards', async () => {
    const gate = createHashingGate({ concurrency: 2, queue: 32 });
    const release = deferred();
    const held = Array.from({ length: 34 }, () => gate.run(() => release.promise));
    await tick();
    expect(gate.stats()).toMatchObject({ running: 2, waiting: 32 });

    const refused = await gate.run(() => Promise.resolve('late')).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ProblemError);
    expect((refused as ProblemError).status).toBe(503);
    expect((refused as ProblemError).detail).toBe(
      'Too many sign-ins are being checked; try again in a moment.',
    );

    release.resolve();
    await Promise.all(held);
    await expect(gate.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('frees its slot when a job fails', async () => {
    const gate = createHashingGate({ concurrency: 1, queue: 1 });
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(gate.run(() => Promise.resolve(1))).resolves.toBe(1);
    expect(gate.stats().running).toBe(0);
  });
});
