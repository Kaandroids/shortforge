import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { measureLatency, percentile } from './latency.js';

describe('percentile', () => {
  const sample = Array.from({ length: 100 }, (_, index) => index + 1);

  it('takes the nearest rank of a fixed sample', () => {
    expect(percentile(sample, 0.95)).toBe(95);
    expect(percentile(sample, 0.5)).toBe(50);
    expect(percentile(sample, 1)).toBe(100);
    expect(percentile([4, 9], 0.95)).toBe(9);
    expect(percentile([7], 0.95)).toBe(7);
  });

  it('answers 0 for no sample and stays inside the list', () => {
    expect(percentile([], 0.95)).toBe(0);
    expect(percentile(sample, 0)).toBe(1);
    expect(percentile(sample, 2)).toBe(100);
  });
});

describe('measureLatency', () => {
  let server: Server | undefined;
  afterEach(async () => {
    const running = server;
    server = undefined;
    if (running !== undefined) {
      running.closeAllConnections();
      await new Promise((resolve) => running.close(resolve));
    }
  });

  async function start(status: number, seen: string[] = []): Promise<string> {
    server = createServer((request, response) => {
      seen.push(`${request.url ?? ''} ${String(request.headers['x-forwarded-for'])}`);
      response.writeHead(status, { Location: 'https://example.test/' }).end();
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('sends the requested number of GETs, each with its own address, and reports the p95', async () => {
    const seen: string[] = [];
    const baseUrl = await start(302, seen);
    const result = await measureLatency({
      baseUrl,
      keyword: 'abc',
      ratePerSecond: 100,
      durationSeconds: 1,
      maxInFlight: 5,
      forwardedFor: (index) => `192.0.2.${index}`,
    });
    expect(result.sent).toBe(100);
    expect(result.redirected).toBe(100);
    expect(result.failed).toBe(0);
    expect(result.outcomes).toEqual({ '302': 100 });
    expect(seen).toHaveLength(100);
    expect(new Set(seen).size).toBe(100);
    expect(seen[0]).toBe('/abc 192.0.2.0');
    expect(result.timesMs).toHaveLength(100);
    expect(result.p95Ms).toBe(result.timesMs[94]);
    expect(result.p95Ms).toBeLessThan(1000);
  });

  it('counts an answer other than 302 and an unreachable server as failed', async () => {
    const baseUrl = await start(404);
    const wrong = await measureLatency({
      baseUrl,
      keyword: 'abc',
      ratePerSecond: 20,
      durationSeconds: 1,
      maxInFlight: 5,
    });
    expect(wrong.failed).toBe(20);
    expect(wrong.redirected).toBe(0);
    expect(wrong.outcomes).toEqual({ '404': 20 });
    const down = await measureLatency({
      baseUrl: 'http://127.0.0.1:1',
      keyword: 'abc',
      ratePerSecond: 5,
      durationSeconds: 1,
      maxInFlight: 5,
    });
    expect(down.failed).toBe(5);
    expect(down.outcomes).toEqual({ error: 5 });
  });

  it('asks for the keywords in turn when it is given a list', async () => {
    const seen: string[] = [];
    const baseUrl = await start(302, seen);
    const result = await measureLatency({
      baseUrl,
      keywords: ['one', 'two', 'three'],
      ratePerSecond: 70,
      durationSeconds: 0.1,
      maxInFlight: 1,
    });
    expect(result.sent).toBe(7);
    expect(result.redirected).toBe(7);
    expect(seen.map((line) => line.split(' ')[0])).toEqual([
      '/one',
      '/two',
      '/three',
      '/one',
      '/two',
      '/three',
      '/one',
    ]);
  });

  it('stops sending and aborts the requests still waiting when its signal aborts', async () => {
    const seen: string[] = [];
    // A server that never answers: every request waits until it is aborted.
    server = createServer((request) => {
      seen.push(request.url ?? '');
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const begin = performance.now();
    const result = await measureLatency({
      baseUrl,
      keyword: 'abc',
      ratePerSecond: 20,
      durationSeconds: 10,
      maxInFlight: 3,
      signal: controller.signal,
    });
    expect(performance.now() - begin).toBeLessThan(2000);
    // Three requests fill the places in flight; nothing more is sent once the signal aborts.
    expect(result.sent).toBe(3);
    expect(result.failed).toBe(3);
    expect(result.redirected).toBe(0);
    expect(result.outcomes).toEqual({ error: 3 });
    expect(seen).toHaveLength(3);
  });

  it('sends nothing with a signal that has aborted already', async () => {
    const seen: string[] = [];
    const baseUrl = await start(302, seen);
    const result = await measureLatency({
      baseUrl,
      keyword: 'abc',
      ratePerSecond: 50,
      durationSeconds: 1,
      maxInFlight: 5,
      signal: AbortSignal.abort(),
    });
    expect(result.sent).toBe(0);
    expect(seen).toEqual([]);
  });

  it('refuses both keyword and keywords, neither of them, and an empty list', async () => {
    const base = {
      baseUrl: 'http://127.0.0.1:1',
      ratePerSecond: 1,
      durationSeconds: 1,
      maxInFlight: 1,
    };
    await expect(measureLatency({ ...base, keyword: 'a', keywords: ['b'] })).rejects.toThrow(
      'exactly one of keyword and keywords',
    );
    await expect(measureLatency(base)).rejects.toThrow('exactly one of keyword and keywords');
    await expect(measureLatency({ ...base, keywords: [] })).rejects.toThrow('at least one keyword');
  });
});
