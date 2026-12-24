// Measures how fast a short link redirects, as the client sees it:
//   pnpm exec tsx scripts/latency.ts <baseUrl> <keyword> [--rate 50] [--seconds 20] [--target-ms 50]
// It sends GET requests at a fixed rate with `redirect: 'manual'`, prints the number sent and the
// p95, and exits 1 when the p95 reaches the target or a request failed. `measureLatency` is also
// used by the end-to-end suite, which checks the server's own figure and the recorded clicks.
import { pathToFileURL } from 'node:url';

export interface LatencyOptions {
  baseUrl: string;
  /** The one short link to request; give this or `keywords`, not both. */
  keyword?: string;
  /** Short links requested in turn (request `index` asks for `keywords[index % length]`). */
  keywords?: readonly string[];
  /** Requests per second. */
  ratePerSecond: number;
  durationSeconds: number;
  /** At most this many requests wait for an answer at once; the sender waits for a free place. */
  maxInFlight: number;
  /** The `X-Forwarded-For` of request `index`, so that each can come from its own address. */
  forwardedFor?: (index: number) => string;
  /**
   * Stops the measurement: no further request is sent and those still waiting are aborted (and
   * counted as failed). The figures of what was sent come back as usual.
   */
  signal?: AbortSignal;
}

export interface LatencyResult {
  /** Requests started. */
  sent: number;
  /** Requests answered with a 302. */
  redirected: number;
  /** Requests that failed or answered something else. */
  failed: number;
  /** Answers by status code, and `error` for requests that got no answer. */
  outcomes: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  /** Every measured time in ascending order, in milliseconds. */
  timesMs: number[];
}

/** The nearest-rank percentile of an ascending list; 0 for an empty one. */
export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(fraction * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

/** Waits `ms`, or less when `signal` aborts first. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** The URLs to request in turn: exactly one of `keyword` and a non-empty `keywords` is required. */
function targetUrls(options: LatencyOptions): string[] {
  const { keyword, keywords } = options;
  if ((keyword === undefined) === (keywords === undefined)) {
    throw new Error('measureLatency needs exactly one of keyword and keywords');
  }
  const list = keywords ?? [keyword ?? ''];
  if (list.length === 0) throw new Error('measureLatency needs at least one keyword');
  return list.map((entry) => new URL(`/${entry}`, options.baseUrl).href);
}

/** Sends the requests and returns the figures; it does not decide whether they are good enough. */
export async function measureLatency(options: LatencyOptions): Promise<LatencyResult> {
  const urls = targetUrls(options);
  const { signal } = options;
  // A function, so that each check reads the signal anew after the waits in the loop.
  const aborted = (): boolean => signal?.aborted === true;
  const total = Math.round(options.ratePerSecond * options.durationSeconds);
  const times: number[] = [];
  let redirected = 0;
  let failed = 0;
  const outcomes: Record<string, number> = {};
  const count = (outcome: string): void => {
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  };
  let inFlight = 0;
  let freed: (() => void) | undefined;
  const started = performance.now();

  const one = async (index: number): Promise<void> => {
    const headers: Record<string, string> = {};
    if (options.forwardedFor !== undefined)
      headers['X-Forwarded-For'] = options.forwardedFor(index);
    const begin = performance.now();
    try {
      const url = urls[index % urls.length] ?? '';
      const response = await fetch(url, {
        redirect: 'manual',
        headers,
        ...(signal === undefined ? {} : { signal }),
      });
      await response.arrayBuffer();
      times.push(performance.now() - begin);
      count(String(response.status));
      if (response.status === 302) redirected += 1;
      else failed += 1;
    } catch {
      count('error');
      failed += 1;
    } finally {
      inFlight -= 1;
      freed?.();
    }
  };

  const running: Promise<void>[] = [];
  let sent = 0;
  for (let index = 0; index < total && !aborted(); index += 1) {
    const due = started + (index * 1000) / options.ratePerSecond;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait, signal);
    // A request in flight ends at once when the signal aborts, so this wait ends too.
    while (inFlight >= options.maxInFlight) {
      await new Promise<void>((resolve) => {
        freed = resolve;
      });
    }
    if (aborted()) break;
    inFlight += 1;
    sent += 1;
    running.push(one(index));
  }
  await Promise.all(running);

  const sorted = [...times].sort((a, b) => a - b);
  return {
    sent,
    redirected,
    failed,
    outcomes,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted.at(-1) ?? 0,
    timesMs: sorted,
  };
}

function option(args: readonly string[], name: string, fallback: number): number {
  const at = args.indexOf(name);
  const value = at === -1 ? fallback : Number(args[at + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} needs a positive number`);
  return value;
}

async function main(args: readonly string[]): Promise<number> {
  const [baseUrl, keyword] = args;
  if (baseUrl === undefined || keyword === undefined || baseUrl.startsWith('--')) {
    console.error(
      'usage: tsx scripts/latency.ts <baseUrl> <keyword> [--rate 50] [--seconds 20] [--target-ms 50]',
    );
    return 2;
  }
  const targetMs = option(args, '--target-ms', 50);
  const result = await measureLatency({
    baseUrl,
    keyword,
    ratePerSecond: option(args, '--rate', 50),
    durationSeconds: option(args, '--seconds', 20),
    maxInFlight: 20,
    // Each request from its own address, so that the click cap of one address does not apply.
    forwardedFor: (index) => `2001:db8:ff:${(index % 65_536).toString(16)}::1`,
  });
  console.log(
    `sent ${result.sent}, redirected ${result.redirected}, failed ${result.failed}; ` +
      `p50 ${result.p50Ms.toFixed(1)} ms, p95 ${result.p95Ms.toFixed(1)} ms, max ${result.maxMs.toFixed(1)} ms ` +
      `(target: p95 under ${targetMs} ms)`,
  );
  return result.failed === 0 && result.p95Ms < targetMs ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
