import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClickFields } from '../stats/index.js';
import { createClickWriter, type ClickJob } from './click-writer.js';

const fields: ClickFields = {
  country: null,
  referrerHost: null,
  browser: null,
  os: null,
  device: null,
};
const job = (linkId: number): ClickJob => ({
  linkId,
  keyword: `k${linkId}`,
  occurredAt: new Date(0),
  fields,
});

interface Held {
  job: ClickJob;
  finish: (found?: boolean) => void;
  fail: (err: Error) => void;
}

/** A `record` whose calls stay open until the test finishes them. */
function holdingRecord() {
  const held: Held[] = [];
  const record = (given: ClickJob): Promise<boolean> =>
    new Promise((resolve, reject) => {
      held.push({ job: given, finish: (found = true) => resolve(found), fail: reject });
    });
  return { held, record };
}

function logger() {
  return { warn: vi.fn(), error: vi.fn() };
}

describe('the click writer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes four jobs at once, keeps the fifth waiting and starts it when one finishes', async () => {
    const { held, record } = holdingRecord();
    const writer = createClickWriter({ record, log: logger(), maxConcurrent: 4, maxQueued: 1000 });
    for (let id = 1; id <= 5; id += 1) writer.enqueue(job(id));
    expect(held.map((h) => h.job.linkId)).toEqual([1, 2, 3, 4]);
    held[0]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(held.map((h) => h.job.linkId)).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps 1,000 jobs waiting in arrival order and drops the 1,001st', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 4, maxQueued: 1000 });
    for (let id = 1; id <= 4 + 1000; id += 1) {
      expect(writer.hasRoom()).toBe(true);
      writer.enqueue(job(id));
    }
    expect(writer.hasRoom()).toBe(false);
    writer.enqueue(job(9999));
    for (const running of [...held]) running.finish();
    await vi.advanceTimersByTimeAsync(0);
    // The fifth job is the first of the queue; the dropped one never ran.
    expect(held[4]?.job.linkId).toBe(5);
    expect(held.some((h) => h.job.linkId === 9999)).toBe(false);
  });

  it('logs the drops of a minute once, with their count and reason', async () => {
    const { record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 1 });
    writer.enqueue(job(1));
    writer.enqueue(job(2));
    for (let n = 0; n < 5; n += 1) writer.enqueue(job(10 + n));
    writer.drop('limit');
    writer.drop('limit');
    expect(log.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(log.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith({ dropped: 5, reason: 'full' }, 'click.dropped');
    expect(log.warn).toHaveBeenCalledWith({ dropped: 2, reason: 'limit' }, 'click.dropped');
    // A quiet minute logs nothing, and a new drop starts a new window.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.warn).toHaveBeenCalledTimes(2);
    writer.drop('full');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.warn).toHaveBeenLastCalledWith({ dropped: 1, reason: 'full' }, 'click.dropped');
  });

  it('logs a failed write with the keyword and link id only, does not retry and goes on', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 10 });
    writer.enqueue(job(1));
    writer.enqueue(job(2));
    held[0]?.fail(new Error('boom'));
    await vi.advanceTimersByTimeAsync(0);
    expect(log.error).toHaveBeenCalledTimes(1);
    const [fieldsLogged, message] = log.error.mock.calls[0] as [Record<string, unknown>, string];
    expect(Object.keys(fieldsLogged).sort()).toEqual(['err', 'keyword', 'linkId']);
    expect(fieldsLogged).toMatchObject({ keyword: 'k1', linkId: 1 });
    expect(message).toBe('click.failed');
    expect(held.map((h) => h.job.linkId)).toEqual([1, 2]);
  });

  it('logs nothing when the link was deleted meanwhile', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 10 });
    writer.enqueue(job(1));
    held[0]?.finish(false);
    await writer.idle();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('drain refuses new jobs and finishes the waiting ones within its time', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 10 });
    writer.enqueue(job(1));
    writer.enqueue(job(2));
    const drained = writer.drain(2000);
    expect(writer.hasRoom()).toBe(false);
    writer.enqueue(job(3));
    held[0]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    held[1]?.finish();
    await drained;
    expect(held.map((h) => h.job.linkId)).toEqual([1, 2]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ dropped: 1, reason: 'shutdown' }, 'click.dropped');
  });

  it('counts a click dropped after the drain began as shutdown and logs it at once', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 10 });
    writer.enqueue(job(1));
    const drained = writer.drain(2000);
    writer.enqueue(job(2));
    expect(log.warn).toHaveBeenCalledWith({ dropped: 1, reason: 'shutdown' }, 'click.dropped');
    // The hook's own drop (no room, or over the cap) is a shutdown drop too.
    writer.drop('full');
    expect(log.warn).toHaveBeenCalledTimes(2);
    held[0]?.finish();
    await drained;
    expect(held).toHaveLength(1);
  });

  it('drain drops the rest after its timeout and logs their number at once', async () => {
    const { held, record } = holdingRecord();
    const log = logger();
    const writer = createClickWriter({ record, log, maxConcurrent: 1, maxQueued: 10 });
    for (let id = 1; id <= 4; id += 1) writer.enqueue(job(id));
    const drained = writer.drain(2000);
    await vi.advanceTimersByTimeAsync(1999);
    expect(log.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await drained;
    // One write is still running and three were waiting.
    expect(log.warn).toHaveBeenCalledWith({ dropped: 4, reason: 'shutdown' }, 'click.dropped');
    held[0]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(held).toHaveLength(1);
  });

  it('resolves idle at once when nothing is waiting or running', async () => {
    const { record } = holdingRecord();
    const writer = createClickWriter({ record, log: logger(), maxConcurrent: 1, maxQueued: 1 });
    await expect(writer.idle()).resolves.toBeUndefined();
  });
});
