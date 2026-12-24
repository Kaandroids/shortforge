import { EventEmitter, getEventListeners } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemError } from '../../shared/problem.js';
import type { Db } from '../operations/index.js';
import { createPublicHandler } from './handler.js';

const reply = {} as FastifyReply;

/** A connection that requests share, as pipelined requests do. */
function connection(): EventEmitter & { destroyed: boolean } {
  return Object.assign(new EventEmitter(), { destroyed: false });
}

/** A request whose visitor can leave before an answer: its signal aborts, as Fastify's does. */
function visitor(url: string, gone = new AbortController(), socket = connection()): FastifyRequest {
  return { url, method: 'GET', socket, signal: gone.signal } as unknown as FastifyRequest;
}

/** A reply that takes the 404 page of a keyword without a link. */
const notFoundReply = (() => {
  const stub = { code: () => stub, header: () => stub, type: () => stub, send: () => stub };
  return stub as unknown as FastifyReply;
})();

describe('prefix shortening', () => {
  function replyStub() {
    const sent: { code?: number; headers: Record<string, string>; body?: unknown } = {
      headers: {},
    };
    const stub = {
      code(code: number) {
        sent.code = code;
        return stub;
      },
      header(name: string, value: string) {
        sent.headers[name] = value;
        return stub;
      },
      type() {
        return stub;
      },
      send(body?: unknown) {
        sent.body = body;
        return stub;
      },
    };
    return { stub: stub as unknown as FastifyReply, sent };
  }

  it('passes the raw request URL with its query string to resolvePrefixShorten and makes no lookup', async () => {
    const resolve = vi.fn(() => '/admin/new?url=x');
    const findByKeyword = vi.fn();
    const handler = createPublicHandler({
      db: {} as Db,
      config: { publicUrl: 'https://sho.rt', publicStats: true },
      resolvePrefixShorten: resolve,
      appFiles: () => undefined,
      log: { warn: vi.fn() },
      findByKeyword,
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 4,
      maxQueuedLookups: 64,
      now: () => Date.now(),
    });
    const { stub, sent } = replyStub();
    const raw = '/https://example.com/x?a=1&b=2';
    await handler.handle({ url: raw, method: 'GET' } as unknown as FastifyRequest, stub);
    expect(resolve).toHaveBeenCalledWith(raw);
    expect(findByKeyword).not.toHaveBeenCalled();
    expect(sent.code).toBe(302);
    expect(sent.headers['Location']).toBe('https://sho.rt/admin/new?url=x');
  });
});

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
      config: { publicUrl: 'http://localhost:3000', publicStats: true },
      resolvePrefixShorten: () => undefined,
      appFiles: () => undefined,
      log,
      findByKeyword: () => new Promise(() => undefined),
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 4,
      maxQueuedLookups: 64,
      now: () => Date.now(),
    });
    return { handler, log };
  }

  it('answers "unavailable" after 3 seconds, however long the query takes', async () => {
    const { handler } = slowHandler();
    const answer = handler.handle(visitor('/abc'), reply).catch((err: unknown) => err);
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
      const answer = handler.handle(visitor('/abc'), reply).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(3000);
      await answer;
    }
    expect(log.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ count: 3 }, 'redirect.lookupSlow');
  });

  it('answers "unavailable" at once when 4 lookups run and 64 wait, and counts it', async () => {
    const { handler, log } = slowHandler();
    const held = Array.from({ length: 4 + 64 }, () =>
      handler.handle(visitor('/abc'), reply).catch(() => 0),
    );
    // The 69th does not join the waiting list: it fails without any time passing.
    const error = await handler.handle(visitor('/abc'), reply).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).status).toBe(503);
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all(held);
    await vi.advanceTimersByTimeAsync(60_000);
    // The 68 slow lookups did not count as such until they timed out; all 69 are in the one line,
    // and the refusal also has its own.
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith({ count: 69 }, 'redirect.lookupSlow');
    expect(log.warn).toHaveBeenCalledWith({ count: 1 }, 'redirect.lookupRefused');
  });

  it('keeps counting a lookup until its query ends, even after the visitor got the 503', async () => {
    const { handler } = slowHandler();
    for (let n = 0; n < 4; n += 1) {
      const answer = handler.handle(visitor('/abc'), reply).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(3000);
      await answer;
    }
    // The four queries never ended, so their connections may still be held: the fifth only
    // waits, and gets the 503 at its own limit.
    const answer = handler.handle(visitor('/abc'), reply).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(3000);
    expect(((await answer) as ProblemError).status).toBe(503);
  });

  it('passes a failure of the query on unchanged', async () => {
    const failure = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    const handler = createPublicHandler({
      db: {} as Db,
      config: { publicUrl: 'http://localhost:3000', publicStats: true },
      resolvePrefixShorten: () => undefined,
      appFiles: () => undefined,
      log: { warn: vi.fn() },
      findByKeyword: () => Promise.reject(failure),
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 4,
      maxQueuedLookups: 64,
      now: () => Date.now(),
    });
    await expect(handler.handle(visitor('/abc'), reply)).rejects.toBe(failure);
  });
});

describe('the waiting list of lookups', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lookups that end only when the test says so, with the keywords in the order they began. */
  function heldHandler(options: { maxQueuedLookups?: number } = {}) {
    const started: string[] = [];
    const ends: (() => void)[] = [];
    const log = { warn: vi.fn() };
    const handler = createPublicHandler({
      db: {} as Db,
      config: { publicUrl: 'http://localhost:3000', publicStats: true },
      resolvePrefixShorten: () => undefined,
      appFiles: () => undefined,
      log,
      findByKeyword: (_db, keyword) => {
        started.push(keyword);
        return new Promise((resolve) => ends.push(() => resolve(undefined)));
      },
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 4,
      maxQueuedLookups: options.maxQueuedLookups ?? 64,
      now: () => Date.now(),
    });
    const visit = (keyword: string, gone = new AbortController(), socket = connection()) =>
      handler.handle(visitor(`/${keyword}`, gone, socket), notFoundReply);
    /** Ends the oldest query still running. */
    const endOne = async () => {
      ends.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    };
    return { visit, started, endOne, log };
  }

  it('starts waiting lookups in arrival order as places come free', async () => {
    const { visit, started, endOne } = heldHandler();
    const answers = ['a1', 'a2', 'a3', 'a4', 'w1', 'w2', 'w3'].map((keyword) =>
      visit(keyword).catch((err: unknown) => err),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4']);
    await endOne();
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'w1']);
    // A newcomer does not overtake the waiters, even when it arrives as a place is handed on.
    const late = visit('late').catch((err: unknown) => err);
    await endOne();
    await endOne();
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'w1', 'w2', 'w3']);
    await endOne();
    expect(started.at(-1)).toBe('late');
    for (let n = 0; n < 4; n += 1) await endOne();
    // Every visitor got an answer (the 404 of a keyword without a link), none a 503.
    for (const answer of [...answers, late]) expect(await answer).not.toBeInstanceOf(Error);
  });

  it('answers "unavailable" at once when the waiting list is full, and takes the next one later', async () => {
    const { visit, started, endOne } = heldHandler({ maxQueuedLookups: 2 });
    const held = ['a1', 'a2', 'a3', 'a4', 'w1', 'w2'].map((keyword) =>
      visit(keyword).catch((err: unknown) => err),
    );
    await vi.advanceTimersByTimeAsync(0);
    const refused = await visit('full').catch((err: unknown) => err);
    expect((refused as ProblemError).status).toBe(503);
    expect(started).not.toContain('full');
    // One query ends, one waiter starts, so there is room in the list again.
    await endOne();
    const admitted = visit('again').catch((err: unknown) => err);
    for (let n = 0; n < 4; n += 1) await endOne();
    expect(started).toContain('again');
    for (let n = 0; n < 3; n += 1) await endOne();
    expect(await admitted).not.toBeInstanceOf(Error);
    for (const answer of held) expect(await answer).not.toBeInstanceOf(Error);
  });

  it('counts the time in the waiting list against the 3-second limit', async () => {
    const { visit, started, endOne, log } = heldHandler();
    for (const keyword of ['a1', 'a2', 'a3', 'a4']) void visit(keyword).catch(() => undefined);
    const neverServed = visit('never').catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1000);
    const servedLate = visit('late').catch((err: unknown) => err);
    // After 2 s of waiting, `never` gets its place and starts a query that does not end.
    await vi.advanceTimersByTimeAsync(1000);
    await endOne();
    expect(started).toContain('never');
    let settled = false;
    void neverServed.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    // 3 s after its arrival, not 3 s after its query began.
    await vi.advanceTimersByTimeAsync(1);
    expect(((await neverServed) as ProblemError).status).toBe(503);
    // `late` never got a place: it leaves the list at its own limit and never queries.
    await vi.advanceTimersByTimeAsync(1000);
    expect(((await servedLate) as ProblemError).status).toBe(503);
    expect(started).not.toContain('late');
    await vi.advanceTimersByTimeAsync(60_000);
    // Three of the first four, `never` and `late`; none was refused.
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith({ count: 5 }, 'redirect.lookupSlow');
  });

  /**
   * The first query ends at 4 s, by a timer set before any waiter's limit, so a synchronous
   * advance of the clock ends it and fires a limit due at the same time in one block.
   */
  function handoverHandler() {
    const started: string[] = [];
    let open = 0;
    let mostOpen = 0;
    const handler = createPublicHandler({
      db: {} as Db,
      config: { publicUrl: 'http://localhost:3000', publicStats: true },
      resolvePrefixShorten: () => undefined,
      appFiles: () => undefined,
      log: { warn: vi.fn() },
      findByKeyword: (_db, keyword) => {
        started.push(keyword);
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        if (keyword !== 'a1') return new Promise(() => undefined);
        return new Promise((resolve) =>
          setTimeout(() => {
            open -= 1;
            resolve(undefined);
          }, 4000),
        );
      },
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 4,
      maxQueuedLookups: 64,
      now: () => Date.now(),
    });
    const visit = (keyword: string, gone = new AbortController()) =>
      handler.handle(visitor(`/${keyword}`, gone), notFoundReply).catch((err: unknown) => err);
    return { visit, started, mostOpen: () => mostOpen };
  }

  it('passes on a place handed to a waiter whose limit passed in the same instant', async () => {
    const { visit, started, mostOpen } = handoverHandler();
    for (const keyword of ['a1', 'a2', 'a3', 'a4']) void visit(keyword);
    await vi.advanceTimersByTimeAsync(1000);
    // Its limit is due at 4 s, the very instant the place of `a1` comes free.
    const expired = visit('expired');
    await vi.advanceTimersByTimeAsync(1000);
    const next = visit('next');
    await vi.advanceTimersByTimeAsync(1999);
    // One synchronous block: the query of `a1` ends, then the limit of `expired` rejects.
    vi.advanceTimersByTime(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(((await expired) as ProblemError).status).toBe(503);
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'next']);
    // The place was not lost, nor counted twice: a newcomer waits behind the four running.
    void visit('newcomer');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).not.toContain('newcomer');
    expect(mostOpen()).toBe(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(((await next) as ProblemError).status).toBe(503);
  });

  it('passes on a place handed to a waiter who disconnects in the same instant', async () => {
    const { visit, started, mostOpen } = handoverHandler();
    for (const keyword of ['a1', 'a2', 'a3', 'a4']) void visit(keyword);
    await vi.advanceTimersByTimeAsync(2000);
    const leaving = new AbortController();
    const left = visit('gone', leaving);
    const next = visit('next');
    await vi.advanceTimersByTimeAsync(0);
    // Set after the timer of `a1`, so it runs right after that query ends, in the same block.
    setTimeout(() => leaving.abort(), 2000);
    await vi.advanceTimersByTimeAsync(1999);
    vi.advanceTimersByTime(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(((await left) as ProblemError).status).toBe(503);
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'next']);
    void visit('newcomer');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).not.toContain('newcomer');
    expect(mostOpen()).toBe(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(((await next) as ProblemError).status).toBe(503);
  });

  it('takes a visitor who disconnects off the waiting list, and runs no query for it', async () => {
    const { visit, started, endOne, log } = heldHandler({ maxQueuedLookups: 2 });
    for (const keyword of ['a1', 'a2', 'a3', 'a4']) void visit(keyword).catch(() => undefined);
    const leaving = new AbortController();
    const left = visit('gone', leaving).catch((err: unknown) => err);
    const stays = visit('stays').catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(0);
    leaving.abort();
    expect(await left).toBeInstanceOf(ProblemError);
    // Its place in the list is free again at once.
    const next = visit('next').catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(0);
    await endOne();
    await endOne();
    expect(started).toEqual(['a1', 'a2', 'a3', 'a4', 'stays', 'next']);
    for (let n = 0; n < 4; n += 1) await endOne();
    expect(await stays).not.toBeInstanceOf(Error);
    expect(await next).not.toBeInstanceOf(Error);
    // Leaving is not a slow lookup.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('leaves no listener behind on the connection or the request, whatever the answer', async () => {
    const started: string[] = [];
    const handler = createPublicHandler({
      db: {} as Db,
      config: { publicUrl: 'http://localhost:3000', publicStats: true },
      resolvePrefixShorten: () => undefined,
      appFiles: () => undefined,
      log: { warn: vi.fn() },
      findByKeyword: (_db, keyword) => {
        started.push(keyword);
        if (keyword === 'hit') return Promise.resolve({ id: 1, url: 'https://example.com/' });
        if (keyword === 'miss') return Promise.resolve(undefined);
        return new Promise(() => undefined);
      },
      lookupTimeoutMs: 3000,
      maxConcurrentLookups: 1,
      maxQueuedLookups: 1,
      now: () => Date.now(),
    });
    // Every request comes over this one connection, as pipelined requests do.
    const socket = connection();
    const before = socket.listenerCount('close');
    const visit = (keyword: string, gone = new AbortController()) => ({
      gone,
      answer: handler
        .handle(visitor(`/${keyword}`, gone, socket), notFoundReply)
        .catch((err: unknown) => err),
    });
    const listeners = (gone: AbortController) => getEventListeners(gone.signal, 'abort').length;
    const expectClean = (gone: AbortController) => {
      expect(socket.listenerCount('close')).toBe(before);
      expect(listeners(gone)).toBe(0);
    };

    const hit = visit('hit');
    expect(await hit.answer).not.toBeInstanceOf(Error);
    expectClean(hit.gone);
    const miss = visit('miss');
    expect(await miss.answer).not.toBeInstanceOf(Error);
    expectClean(miss.gone);
    // Its query never ends, so it keeps the only place from here on.
    const timedOut = visit('held');
    await vi.advanceTimersByTimeAsync(3000);
    expect(((await timedOut.answer) as ProblemError).status).toBe(503);
    expectClean(timedOut.gone);

    const waiting = visit('waits');
    await vi.advanceTimersByTimeAsync(0);
    // One listener per waiting request, on its own signal; none on the connection.
    expect(listeners(waiting.gone)).toBe(1);
    expect(socket.listenerCount('close')).toBe(before);
    const full = visit('full');
    expect(((await full.answer) as ProblemError).status).toBe(503);
    expectClean(full.gone);
    await vi.advanceTimersByTimeAsync(3000);
    expect(((await waiting.answer) as ProblemError).status).toBe(503);
    expectClean(waiting.gone);

    const leaving = visit('gone');
    await vi.advanceTimersByTimeAsync(0);
    leaving.gone.abort();
    expect(((await leaving.answer) as ProblemError).status).toBe(503);
    expectClean(leaving.gone);
    expect(started).toEqual(['hit', 'miss', 'held']);
  });

  it('runs no query for a visitor whose connection closed before the lookup', async () => {
    const { visit, started } = heldHandler();
    const closed = connection();
    closed.destroyed = true;
    const answer = await visit('late', new AbortController(), closed).catch((err: unknown) => err);
    expect((answer as ProblemError).status).toBe(503);
    expect(started).toEqual([]);
  });
});
