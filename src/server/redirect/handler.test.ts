import type { FastifyReply, FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import type { Db } from '../operations/index.js';
import { createPublicHandler } from './handler.js';

const request = { url: '/abc', method: 'GET' } as unknown as FastifyRequest;
const reply = {} as FastifyReply;

describe('the lookup time limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function slowHandler() {
    const log = { warn: vi.fn() };
    const handler = createPublicHandler({
      db: {} as Db,
      log,
      findByKeyword: () => new Promise(() => undefined),
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 6,
      now: () => Date.now(),
    });
    return { handler, log };
  }

  it('answers "unavailable" after 3 seconds, however long the query takes', async () => {
    const { handler } = slowHandler();
    const answer = handler.handle(request, reply).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(2999);
    let settled = false;
    void answer.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await answer;
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(503);
  });

  it('logs redirect.lookupSlow once for several slow lookups in a minute, with their count', async () => {
    const { handler, log } = slowHandler();
    for (let n = 0; n < 3; n += 1) {
      const answer = handler.handle(request, reply).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(3000);
      await answer;
    }
    expect(log.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ count: 3 }, 'redirect.lookupSlow');
  });

  it('answers "unavailable" at once when 6 lookups are already waiting, and counts it', async () => {
    const { handler, log } = slowHandler();
    const waiting = Array.from({ length: 6 }, () => handler.handle(request, reply).catch(() => 0));
    // The seventh does not queue for a connection: it fails without any time passing.
    const error = await handler.handle(request, reply).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(503);
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all(waiting);
    await vi.advanceTimersByTimeAsync(60_000);
    // Six slow lookups did not count as such until they timed out; all seven are in the one line.
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ count: 7 }, 'redirect.lookupSlow');
  });

  it('keeps counting a lookup until its query ends, even after the visitor got the 503', async () => {
    const { handler } = slowHandler();
    for (let n = 0; n < 6; n += 1) {
      const answer = handler.handle(request, reply).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(3000);
      await answer;
    }
    // The six queries never ended, so their connections may still be held.
    const error = await handler.handle(request, reply).catch((err: unknown) => err);
    expect((error as ProblemError).status).toBe(503);
  });

  it('passes a failure of the query on unchanged', async () => {
    const failure = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    const handler = createPublicHandler({
      db: {} as Db,
      log: { warn: vi.fn() },
      findByKeyword: () => Promise.reject(failure),
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 6,
      now: () => Date.now(),
    });
    await expect(handler.handle(request, reply)).rejects.toBe(failure);
  });
});
