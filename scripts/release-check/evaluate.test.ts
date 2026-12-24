import { describe, expect, it } from 'vitest';
import { addToList, emptyTotals, formatReport } from '../../src/server/importer/report.js';
import { generateYourlsData } from '../../src/server/test/yourls-data.js';
import {
  buildResult,
  evaluateReleaseCheck,
  formatSummary,
  parseImportReport,
  resultFiles,
  THRESHOLDS,
  type CheckEnvironment,
  type ContainerMeasurement,
  type ImportFigures,
  type ReleaseCheckMeasurements,
} from './evaluate.js';

const figures: ImportFigures = {
  linksRead: 5000,
  linksImported: 4990,
  linksRenamed: 0,
  linksSkipped: 10,
  skipped: { url_scheme: 10 },
  clicksEvents: 90_000,
  clicksDaily: 109_400,
  clicksTotalsOnly: 3493,
  clicksSkippedLinks: 400,
  clicksOrphan: 200,
  totalsRaised: 480,
};

const container = (
  service: ContainerMeasurement['service'],
  peakMb: number,
  extra: Partial<ContainerMeasurement> = {},
): ContainerMeasurement => ({
  service,
  peakMb,
  sampledMaxMb: peakMb - 10,
  peakSource: 'cgroup',
  oomKilled: false,
  restartCount: 0,
  ...extra,
});

/** A run that passes every limit. */
function passing(): ReleaseCheckMeasurements {
  return {
    version: '1.0.0',
    imageId: 'sha256:aaaa',
    healthVersion: '1.0.0',
    runningImageId: 'sha256:aaaa',
    import: {
      exitCode: 0,
      durationMs: 120_000,
      expected: structuredClone(figures),
      reported: structuredClone(figures),
    },
    latency: {
      client: { sent: 3000, redirected: 3000, failed: 0, p50Ms: 4, p95Ms: 9.5, maxMs: 30 },
      server: { lines: 3000, p50Ms: 1.2, p95Ms: 3.4, maxMs: 12 },
    },
    load: {
      durationSeconds: 300,
      redirects: { sent: 30_000, redirected: 30_000, failed: 0, p50Ms: 5, p95Ms: 12, maxMs: 80 },
      publicStats: { sent: 300, failed: 0 },
      linkLists: { sent: 600, failed: 0 },
    },
    containers: [
      container('shortforge', 300),
      container('db', 400),
      container('caddy', 60),
      container('import', 250),
    ],
  };
}

const environment: CheckEnvironment = {
  date: '2026-12-24T10:00:00.000Z',
  commit: '0123456789abcdef0123456789abcdef01234567',
  dockerVersion: '29.1.0',
  kernelVersion: '6.12.0',
  cpus: 4,
  memoryMb: 7936,
};

describe('evaluateReleaseCheck', () => {
  it('passes a run within every limit', () => {
    const verdict = evaluateReleaseCheck(passing());
    expect(verdict.failures).toEqual([]);
    expect(verdict.passed).toBe(true);
    expect(verdict.peakSumMb).toBe(1010);
  });

  it('fails a server p95 of 50.0 ms, and passes one just below', () => {
    const run = passing();
    if (run.latency === undefined) throw new Error('sample without latency');
    run.latency.server.p95Ms = 49.9;
    expect(evaluateReleaseCheck(run).passed).toBe(true);
    run.latency.server.p95Ms = 50;
    const verdict = evaluateReleaseCheck(run);
    expect(verdict.passed).toBe(false);
    expect(verdict.failures).toEqual(['the server p95 is 50.0 ms (limit: under 50 ms)']);
  });

  it('fails a slow sample at the client through Caddy', () => {
    const run = passing();
    if (run.latency === undefined) throw new Error('sample without latency');
    run.latency.client.p95Ms = 50;
    expect(evaluateReleaseCheck(run).failures).toEqual([
      'the client p95 is 50.0 ms (limit: under 50 ms)',
    ]);
  });

  it('fails when a request of the latency phase failed', () => {
    const run = passing();
    if (run.latency === undefined) throw new Error('sample without latency');
    run.latency.client.failed = 1;
    expect(evaluateReleaseCheck(run).failures).toEqual(['1 requests of the latency phase failed']);
  });

  it('fails when no server request line was found', () => {
    const run = passing();
    if (run.latency === undefined) throw new Error('sample without latency');
    run.latency.server = { lines: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
    expect(evaluateReleaseCheck(run).passed).toBe(false);
  });

  it('fails when the server logged fewer than 95 % of the redirects, and passes at 95 %', () => {
    const run = passing();
    if (run.latency === undefined) throw new Error('sample without latency');
    run.latency.server.lines = 2850;
    expect(evaluateReleaseCheck(run).passed).toBe(true);
    run.latency.server.lines = 2849;
    expect(evaluateReleaseCheck(run).failures).toEqual([
      'only 2849 request lines were found for 3000 redirects (at least 95 % needed)',
    ]);
    const result = buildResult(run, evaluateReleaseCheck(run), environment);
    expect(formatSummary(result)).toContain(
      '| Redirect p95 at the server | 3.4 ms | under 50 ms | fail |',
    );
  });

  it('passes a load phase with 1 % of its requests failed, and fails one more', () => {
    const run = passing();
    if (run.load === undefined) throw new Error('sample without load');
    // 30,900 requests in all: 309 failures are 1 %.
    run.load.redirects.failed = 300;
    run.load.redirects.redirected = 29_700;
    run.load.redirects.outcomes = { '302': 29_700, '502': 200, error: 100 };
    run.load.publicStats.failed = 5;
    run.load.linkLists.failed = 4;
    expect(evaluateReleaseCheck(run).failures).toEqual([]);
    run.load.linkLists.failed = 5;
    const verdict = evaluateReleaseCheck(run);
    expect(verdict.failures).toEqual([
      '310 of 30900 requests of the load phase failed (limit: 1 %)',
    ]);
    const summary = formatSummary(buildResult(run, verdict, environment));
    expect(summary).toContain(
      '| Failed requests (load phase) | 310 of 30900 | at most 1 % | fail |',
    );
  });

  it('counts a failure of any kind of load request towards the limit', () => {
    for (const kind of ['redirects', 'publicStats', 'linkLists'] as const) {
      const run = passing();
      if (run.load === undefined) throw new Error('sample without load');
      run.load[kind].failed = 310;
      expect(evaluateReleaseCheck(run).passed).toBe(false);
    }
  });

  it('fails a load phase that sent no request', () => {
    const run = passing();
    if (run.load === undefined) throw new Error('sample without load');
    run.load.redirects = { sent: 0, redirected: 0, failed: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
    run.load.publicStats = { sent: 0, failed: 0 };
    run.load.linkLists = { sent: 0, failed: 0 };
    expect(evaluateReleaseCheck(run).failures).toEqual(['the load phase sent no request']);
  });

  it.each(['shortforge', 'db', 'caddy', 'import'] as const)(
    'fails when %s was killed for lack of memory',
    (service) => {
      const run = passing();
      run.containers = run.containers.map((entry) =>
        entry.service === service ? { ...entry, oomKilled: true } : entry,
      );
      expect(evaluateReleaseCheck(run).failures).toEqual([
        `${service} was killed for lack of memory`,
      ]);
    },
  );

  it('fails when a container restarted', () => {
    const run = passing();
    run.containers = run.containers.map((entry) =>
      entry.service === 'db' ? { ...entry, restartCount: 1 } : entry,
    );
    expect(evaluateReleaseCheck(run).failures).toEqual(['db restarted 1 times']);
  });

  it('fails a peak sum of 1,537 MiB and passes 1,536 MiB', () => {
    const run = passing();
    run.containers = [
      container('shortforge', 512),
      container('db', 512),
      container('caddy', 128),
      container('import', 384),
    ];
    expect(evaluateReleaseCheck(run).passed).toBe(true);
    run.containers[3] = container('import', 385);
    const verdict = evaluateReleaseCheck(run);
    expect(verdict.peakSumMb).toBe(THRESHOLDS.peakSumMb + 1);
    expect(verdict.failures).toEqual(['the memory peaks add up to 1537 MiB (limit: 1,536 MiB)']);
  });

  it('fails when a container has no memory figure', () => {
    const run = passing();
    run.containers = run.containers.filter((entry) => entry.service !== 'caddy');
    expect(evaluateReleaseCheck(run).failures).toEqual(['no memory figure for caddy']);
  });

  it('fails a report that differs from the generated data, naming the figure', () => {
    const run = passing();
    if (run.import?.reported === undefined) throw new Error('sample without a report');
    run.import.reported.clicksOrphan = 199;
    run.import.reported.skipped = { url_scheme: 9, url_invalid: 1 };
    expect(evaluateReleaseCheck(run).failures).toEqual([
      'the import report differs (clicksOrphan: expected 200, reported 199; ' +
        'skipped url_invalid: expected 0, reported 1; skipped url_scheme: expected 10, reported 9)',
    ]);
  });

  it('fails an import that exited with an error or printed no report', () => {
    const run = passing();
    if (run.import === undefined) throw new Error('sample without an import');
    run.import.exitCode = 1;
    delete run.import.reported;
    expect(evaluateReleaseCheck(run).failures).toEqual([
      'the import exited with code 1',
      'the import report could not be read',
    ]);
  });

  it('fails a wrong version, a wrong image and a missing phase', () => {
    const run = passing();
    run.healthVersion = '0.9.0';
    run.runningImageId = 'sha256:bbbb';
    delete run.load;
    expect(evaluateReleaseCheck(run).failures).toEqual([
      '/healthz reports version 0.9.0, not 1.0.0',
      'the running shortforge container does not use the image under test',
      'the load phase did not run',
    ]);
  });

  it('fails a run that stopped early, with its reason first', () => {
    const verdict = evaluateReleaseCheck({
      version: '1.0.0',
      imageId: 'sha256:aaaa',
      containers: [],
      error: 'the stack did not become healthy',
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.failures[0]).toBe('the check stopped: the stack did not become healthy');
  });
});

describe('the result files', () => {
  it('leave out planted secrets: extra fields are not copied and known values are removed', () => {
    const token = 'setup-token-Zx81kq0PlantedValue'; // gitleaks:allow
    const password = 'f00dfeedf00dfeedf00dfeedf00dfeed'; // gitleaks:allow
    const key = 'sfk_plantedApiKey1234567890'; // gitleaks:allow
    const run = passing() as ReleaseCheckMeasurements & Record<string, unknown>;
    // Fields the check must never write, planted on the measurements.
    Object.assign(run, { token, password, apiKey: key, env: `POSTGRES_PASSWORD=${password}` });
    Object.assign(run.containers[0] as object, {
      logs: `{"event":"setup.token","token":"${token}"}`,
    });
    // A failure text that carries a secret by mistake.
    run.error = `request with ${key} failed`;
    const result = buildResult(run, evaluateReleaseCheck(run), environment);
    const { json, markdown } = resultFiles(result, [token, password, key]);
    for (const text of [json, markdown]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(password);
      expect(text).not.toContain(key);
      expect(text).not.toMatch(/"(token|password|apiKey|env|logs)"/);
    }
    expect(json).toContain('request with [redacted] failed');
  });

  it('hold every measurement, the thresholds, the image and the environment', () => {
    const run = passing();
    const result = buildResult(run, evaluateReleaseCheck(run), environment);
    const parsed = JSON.parse(resultFiles(result, []).json) as typeof result;
    expect(parsed).toEqual({
      passed: true,
      failures: [],
      thresholds: { p95Ms: 50, peakSumMb: 1536, loadFailedShare: 0.01, serverLinesShare: 0.95 },
      version: '1.0.0',
      imageId: 'sha256:aaaa',
      environment,
      healthVersion: '1.0.0',
      runningImageId: 'sha256:aaaa',
      peakSumMb: 1010,
      import: run.import,
      latency: run.latency,
      load: run.load,
      containers: run.containers,
      error: null,
    });
  });

  it('summarise the run in one table for the release notes', () => {
    const run = passing();
    const result = buildResult(run, evaluateReleaseCheck(run), environment);
    expect(formatSummary(result)).toBe(
      [
        '## Release check of 1.0.0: passed',
        '',
        'Image `sha256:aaaa`, 2026-12-24T10:00:00.000Z, commit `0123456789abcdef0123456789abcdef01234567`, ' +
          'Docker 29.1.0, kernel 6.12.0, 4 CPUs, 7,936 MiB. The Compose limits of the release ' +
          '(512 MiB for the application and the database, 128 MiB for Caddy) with one CPU per service.',
        '',
        '| Check | Measured | Limit | Result |',
        '|---|---|---|---|',
        '| Redirect p95 at the server | 3.4 ms | under 50 ms | pass |',
        '| Redirect p95 through Caddy | 9.5 ms | under 50 ms | pass |',
        '| Failed requests (latency phase) | 0 of 3000 | none | pass |',
        '| Failed requests (load phase) | 0 of 30900 | at most 1 % | pass |',
        '| Memory peaks added up | 1,010 MiB | at most 1,536 MiB | pass |',
        '| Out-of-memory kills and restarts | none | none | pass |',
        '| Test import report | matches | matches the generated data | pass |',
        '',
        '| Container | Peak memory | Highest sample |',
        '|---|---|---|',
        '| shortforge | 300 MiB | 290 MiB |',
        '| db | 400 MiB | 390 MiB |',
        '| caddy | 60 MiB | 50 MiB |',
        '| import | 250 MiB | 240 MiB |',
        '',
      ].join('\n'),
    );
  });

  it('list the failures under the table of a failed run', () => {
    const run = passing();
    run.containers[1] = container('db', 500, { oomKilled: true });
    const result = buildResult(run, evaluateReleaseCheck(run), environment);
    const summary = formatSummary(result);
    expect(summary).toContain('## Release check of 1.0.0: failed');
    expect(summary).toContain('| Out-of-memory kills and restarts | db killed | none | fail |');
    expect(summary).toContain('Failures:\n\n- db was killed for lack of memory\n');
  });
});

describe('parseImportReport', () => {
  it("reads every figure of the importer's own report", () => {
    const totals = emptyTotals();
    Object.assign(totals, {
      linksRead: 5000,
      linksImported: 4990,
      linksRenamed: 3,
      clicksEvents: 90_000,
      clicksDaily: 109_400,
      clicksTotalsOnly: 3493,
      clicksSkippedLinks: 400,
      clicksOrphan: 200,
    });
    totals.skipped.url_scheme = 9;
    totals.skipped.keyword_taken = 1;
    for (let index = 0; index < 10; index += 1) {
      addToList(totals.skippedList, { keyword: `k${index}`, reason: 'url_scheme' });
    }
    for (let index = 0; index < 480; index += 1) {
      addToList(totals.raisedList, { keyword: `r${index}`, rows: 5, clicks: 4 });
    }
    const report = formatReport(totals, { dryRun: false, stoppedEarly: false, durationMs: 61_000 });
    expect(parseImportReport(report)).toEqual({
      linksRead: 5000,
      linksImported: 4990,
      linksRenamed: 3,
      linksSkipped: 10,
      skipped: { url_scheme: 9, keyword_taken: 1 },
      clicksEvents: 90_000,
      clicksDaily: 109_400,
      clicksTotalsOnly: 3493,
      clicksSkippedLinks: 400,
      clicksOrphan: 200,
      totalsRaised: 480,
    });
  });

  it('reads a report without skipped or raised links', () => {
    const report = formatReport(emptyTotals(), {
      dryRun: false,
      stoppedEarly: false,
      durationMs: 0,
    });
    expect(parseImportReport(report)).toEqual({
      linksRead: 0,
      linksImported: 0,
      linksRenamed: 0,
      linksSkipped: 0,
      skipped: {},
      clicksEvents: 0,
      clicksDaily: 0,
      clicksTotalsOnly: 0,
      clicksSkippedLinks: 0,
      clicksOrphan: 0,
      totalsRaised: 0,
    });
  });

  it('answers undefined for text that is not a report', () => {
    expect(parseImportReport('')).toBeUndefined();
    expect(parseImportReport('Links read 5\n')).toBeUndefined();
  });
});

describe('generateYourlsData', () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const sizes = { links: 1200, clicks: 30_000, days: 400 };

  it('is deterministic for a seed and differs for another', () => {
    const one = generateYourlsData(1, sizes, { now });
    expect(generateYourlsData(1, sizes, { now })).toEqual(one);
    expect(generateYourlsData(2, sizes, { now }).clicks[0]).not.toEqual(one.clicks[0]);
  });

  it('has the sizes asked for, unique keywords and URLs, and no click near the cut-off', () => {
    const data = generateYourlsData(1, sizes, { now });
    expect(data.links).toHaveLength(1200);
    expect(data.clicks).toHaveLength(30_000);
    expect(new Set(data.links.map((link) => link.keyword)).size).toBe(1200);
    expect(new Set(data.links.map((link) => link.url)).size).toBe(1200);
    for (const keyword of data.keywords) expect(keyword).toMatch(/^[A-Za-z0-9_-]{1,100}$/);
    const cutoff = now.getTime() - 180 * 86_400_000;
    const earliest = now.getTime() - 400 * 86_400_000;
    for (const click of data.clicks) {
      const time = Date.parse(`${click.clickTime.replace(' ', 'T')}Z`);
      expect(Math.abs(time - cutoff)).toBeGreaterThanOrEqual(12 * 3_600_000);
      expect(time).toBeGreaterThanOrEqual(earliest);
      expect(time).toBeLessThan(now.getTime());
    }
  });

  it('expects numbers that agree with the rows, counted again here', () => {
    const data = generateYourlsData(7, sizes, { now });
    const cutoff = now.getTime() - 180 * 86_400_000;
    const skipped = data.links.filter((link) => link.url.startsWith('ftp:'));
    const imported = data.links.filter((link) => !link.url.startsWith('ftp:'));
    const byKeyword = new Map<string, { rows: number; events: number }>();
    let orphans = 0;
    const keywords = new Set(data.links.map((link) => link.keyword));
    for (const click of data.clicks) {
      if (!keywords.has(click.shorturl)) {
        orphans += 1;
        continue;
      }
      const entry = byKeyword.get(click.shorturl) ?? { rows: 0, events: 0 };
      entry.rows += 1;
      if (Date.parse(`${click.clickTime.replace(' ', 'T')}Z`) >= cutoff) entry.events += 1;
      byKeyword.set(click.shorturl, entry);
    }
    const of = (keyword: string) => byKeyword.get(keyword) ?? { rows: 0, events: 0 };
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    expect(data.keywords).toEqual(imported.map((link) => link.keyword));
    expect(data.expected).toEqual({
      linksRead: 1200,
      linksImported: imported.length,
      linksRenamed: 0,
      linksSkipped: skipped.length,
      skipped: { url_scheme: skipped.length },
      clicksEvents: sum(imported.map((link) => of(link.keyword).events)),
      clicksDaily: sum(imported.map((link) => of(link.keyword).rows - of(link.keyword).events)),
      clicksTotalsOnly: sum(
        imported.map((link) => Math.max(0, (link.clicks ?? 0) - of(link.keyword).rows)),
      ),
      clicksSkippedLinks: sum(skipped.map((link) => link.clicks ?? 0)),
      clicksOrphan: orphans,
      totalsRaised: imported.filter((link) => of(link.keyword).rows > (link.clicks ?? 0)).length,
    });
    // Every case is present: skipped links, orphans, counters above and below the log.
    expect(skipped.length).toBe(2);
    expect(orphans).toBe(30);
    expect(data.expected.clicksTotalsOnly).toBeGreaterThan(0);
    expect(data.expected.totalsRaised).toBeGreaterThan(0);
    expect(data.expected.clicksEvents).toBeGreaterThan(0);
    expect(data.expected.clicksDaily).toBeGreaterThan(0);
  });

  it('makes every click an event with retention 0', () => {
    const data = generateYourlsData(
      1,
      { links: 100, clicks: 1000, days: 30 },
      {
        now,
        retentionDays: 0,
      },
    );
    expect(data.expected.clicksDaily).toBe(0);
    expect(data.expected.clicksEvents).toBe(1000 - data.expected.clicksOrphan - sumSkipped(data));
  });
});

function sumSkipped(data: ReturnType<typeof generateYourlsData>): number {
  const skipped = new Set(
    data.links.filter((link) => link.url.startsWith('ftp:')).map((link) => link.keyword),
  );
  return data.clicks.filter((click) => skipped.has(click.shorturl)).length;
}
