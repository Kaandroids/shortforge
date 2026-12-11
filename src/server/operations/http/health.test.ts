import { describe, expect, it, vi } from 'vitest';
import { createSharedCheck } from './health.js';

const log = () => ({ warn: vi.fn(), info: vi.fn() });

describe('createSharedCheck', () => {
  it('runs one check for concurrent callers', async () => {
    let calls = 0;
    const check = createSharedCheck(
      { check: () => (calls++, new Promise((resolve) => setTimeout(resolve, 10))) },
      log(),
    );
    const results = await Promise.all(Array.from({ length: 10 }, () => check()));
    expect(results).toEqual(Array<boolean>(10).fill(true));
    expect(calls).toBe(1);
  });

  it('reuses a settled result for two seconds, then runs a new check', async () => {
    let clock = 1000;
    const database = { check: vi.fn(() => Promise.resolve()) };
    const check = createSharedCheck(database, log(), () => clock);
    await check();
    clock += 1999;
    await check();
    expect(database.check).toHaveBeenCalledTimes(1);
    clock += 1;
    await check();
    expect(database.check).toHaveBeenCalledTimes(2);
  });

  it('asks the database to answer within 2 seconds', async () => {
    const database = { check: vi.fn(() => Promise.resolve()) };
    await createSharedCheck(database, log())();
    expect(database.check).toHaveBeenCalledWith(2000);
  });

  it('logs a change of state once, through the err serializer field', async () => {
    let clock = 0;
    let failing = true;
    const out = log();
    const check = createSharedCheck(
      { check: () => (failing ? Promise.reject(new Error('down')) : Promise.resolve()) },
      out,
      () => clock,
    );
    expect(await check()).toBe(false);
    clock += 2000;
    expect(await check()).toBe(false);
    expect(out.warn).toHaveBeenCalledTimes(1);
    expect(out.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) as Error },
      'database check failed',
    );
    failing = false;
    clock += 2000;
    expect(await check()).toBe(true);
    expect(out.info).toHaveBeenCalledWith('database check recovered');
    clock += 2000;
    await check();
    expect(out.info).toHaveBeenCalledTimes(1);
  });
});
