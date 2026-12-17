import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { measureLatency, percentile } from '../scripts/latency.js';
import { addressOf, seedLinks, token } from './links.js';
import { expectClickCount } from './redirect.js';
import { baseURL } from './users.js';

// Runs alone in the `latency` project, after the counters spec. It sends 50 redirects a second for
// 20 seconds, each from its own address (so the click cap of one address does not apply), and
// checks the client's p95, the server's own p95 from its request lines, and that every click was
// recorded. The reference machine runs the same script against the 50 ms target of ADR 0028.
const SPEC = 'redirect';
const address = addressOf(SPEC);

interface RequestLine {
  msg?: string;
  method?: string;
  route?: string | null;
  status?: number;
  durationMs?: number;
  time?: string;
}

function requestLines(since: number): RequestLine[] {
  const output = execFileSync(
    'docker',
    [
      'compose',
      '-f',
      'compose.yaml',
      '-f',
      'compose.dev.yaml',
      'logs',
      '--no-log-prefix',
      '--since',
      new Date(since - 5000).toISOString(),
      'shortforge',
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const lines: RequestLine[] = [];
  for (const text of output.split('\n')) {
    if (!text.startsWith('{')) continue;
    try {
      const line = JSON.parse(text) as RequestLine;
      if (line.msg === 'request') lines.push(line);
    } catch {
      // Not a JSON line.
    }
  }
  return lines;
}

test('redirects at 50 a second: client p95 under 50 ms, server p95 under 25 ms, every click recorded', async ({
  playwright,
}) => {
  test.setTimeout(180_000);
  const id = token();
  const [link] = await seedLinks(playwright, SPEC, address, [
    { keyword: `${id}-lat`, url: `https://latency-${id}.example.test/` },
  ]);
  if (link === undefined) throw new Error('the seeded link is missing');

  const start = Date.now();
  const result = await measureLatency({
    baseUrl: baseURL,
    keyword: link.keyword,
    ratePerSecond: 50,
    durationSeconds: 20,
    maxInFlight: 20,
    // The 64-bit prefix counts for the click cap, so every request gets a prefix of its own.
    forwardedFor: (index) => `2001:db8:16:${index.toString(16)}::1`,
  });
  const end = Date.now();
  expect(result.sent).toBe(1000);
  expect(result.failed).toBe(0);
  expect(result.p95Ms, `client p95 ${result.p95Ms.toFixed(1)} ms`).toBeLessThan(50);

  const served = requestLines(start).filter(
    (line) =>
      line.method === 'GET' &&
      line.status === 302 &&
      line.route === null &&
      typeof line.time === 'string' &&
      Date.parse(line.time) >= start &&
      Date.parse(line.time) <= end + 2000,
  );
  expect(served.length).toBe(result.sent);
  const durations = served.map((line) => line.durationMs ?? Infinity).sort((a, b) => a - b);
  const serverP95 = percentile(durations, 0.95);
  expect(serverP95, `server p95 ${serverP95.toFixed(1)} ms`).toBeLessThan(25);

  await expectClickCount(playwright, SPEC, address, link.id, result.sent);
});
