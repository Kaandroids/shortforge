// The verdict of the release check and its result files. Everything here is pure: the check
// (scripts/release-check.ts) measures, this file decides and writes the text. No password, token,
// key or log line reaches a result: the writer copies named fields only and removes every secret
// the check knows of from the text it writes.
import type { ExpectedImportReport } from '../../src/server/test/yourls-data.js';

/** The limits of the release (ADR 0010, ADR 0028, ADR 0030). */
export const THRESHOLDS = {
  /** A p95 at the server or through Caddy fails at this value or above, in milliseconds. */
  p95Ms: 50,
  /** The peaks of the application, the database, Caddy and the import together, in MiB. */
  peakSumMb: 1536,
  /** The load phase fails when more than this share of its requests failed. */
  loadFailedShare: 0.01,
  /**
   * The server's request lines in the measured window must reach this share of the redirects the
   * client counted; fewer means the window missed lines (a clock that drifted) and the server p95
   * stands on a part of the sample only.
   */
  serverLinesShare: 0.95,
} as const;

/** The containers whose peaks are added up. */
export const MEASURED_SERVICES = ['shortforge', 'db', 'caddy', 'import'] as const;
export type MeasuredService = (typeof MEASURED_SERVICES)[number];

export type ImportFigures = ExpectedImportReport;

export interface ContainerMeasurement {
  service: MeasuredService;
  /** The highest memory use: the cgroup's `memory.peak` where it could be read, else the samples. */
  peakMb: number;
  /** The highest `docker stats` sample. */
  sampledMaxMb: number;
  /** `cgroup` when `peakMb` is the cgroup's own peak, `samples` when it is the highest sample. */
  peakSource: 'cgroup' | 'samples';
  oomKilled: boolean;
  restartCount: number;
}

export interface ClientLatency {
  sent: number;
  redirected: number;
  failed: number;
  /** Answers by status code, and `error` for requests without an answer. */
  outcomes?: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface ServerLatency {
  /** Request lines of redirects (302, no route) logged in the measured window. */
  lines: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface CallCounts {
  sent: number;
  failed: number;
}

export interface ReleaseCheckMeasurements {
  version: string;
  /** The image ID given with `--image`, resolved to its full form. */
  imageId: string;
  /** The `version` that `GET /healthz` answered. */
  healthVersion?: string;
  /** The image ID of the running `shortforge` container. */
  runningImageId?: string;
  import?: {
    exitCode: number | null;
    durationMs: number;
    expected: ImportFigures;
    /** The figures read from the report on stdout; absent when it could not be read. */
    reported?: ImportFigures;
  };
  latency?: { client: ClientLatency; server: ServerLatency };
  load?: {
    durationSeconds: number;
    /** How long the load phase took in fact, in seconds. */
    elapsedSeconds?: number;
    redirects: ClientLatency;
    publicStats: CallCounts;
    linkLists: CallCounts;
  };
  containers: ContainerMeasurement[];
  /** Why the check stopped before its end, as a fixed text of the check. */
  error?: string;
}

export interface Verdict {
  passed: boolean;
  failures: string[];
  peakSumMb: number;
}

const IMPORT_KEYS = [
  'linksRead',
  'linksImported',
  'linksRenamed',
  'linksSkipped',
  'clicksEvents',
  'clicksDaily',
  'clicksTotalsOnly',
  'clicksSkippedLinks',
  'clicksOrphan',
  'totalsRaised',
] as const satisfies readonly (keyof ImportFigures)[];

/** The differences between the expected and the reported import figures; none when they agree. */
export function importDifferences(expected: ImportFigures, reported: ImportFigures): string[] {
  const differences: string[] = [];
  for (const key of IMPORT_KEYS) {
    if (expected[key] !== reported[key]) {
      differences.push(`${key}: expected ${expected[key]}, reported ${reported[key]}`);
    }
  }
  const reasons = new Set([...Object.keys(expected.skipped), ...Object.keys(reported.skipped)]);
  for (const reason of [...reasons].sort()) {
    const want = expected.skipped[reason] ?? 0;
    const got = reported.skipped[reason] ?? 0;
    if (want !== got) differences.push(`skipped ${reason}: expected ${want}, reported ${got}`);
  }
  return differences;
}

/** The sum of the peaks of the measured containers, in MiB. */
export function peakSum(containers: readonly ContainerMeasurement[]): number {
  return containers
    .filter((container) => (MEASURED_SERVICES as readonly string[]).includes(container.service))
    .reduce((sum, container) => sum + container.peakMb, 0);
}

/** Decides the release check: every limit of the release, and every phase present. */
export function evaluateReleaseCheck(m: ReleaseCheckMeasurements): Verdict {
  const failures: string[] = [];
  if (m.error !== undefined) failures.push(`the check stopped: ${m.error}`);

  if (m.healthVersion === undefined) failures.push('the version was not checked');
  else if (m.healthVersion !== m.version) {
    failures.push(`/healthz reports version ${m.healthVersion}, not ${m.version}`);
  }
  if (m.runningImageId === undefined) failures.push('the running image was not checked');
  else if (m.runningImageId !== m.imageId) {
    failures.push('the running shortforge container does not use the image under test');
  }

  if (m.import === undefined) failures.push('the test import did not run');
  else {
    if (m.import.exitCode !== 0) {
      failures.push(`the import exited with code ${String(m.import.exitCode)}`);
    }
    if (m.import.reported === undefined) failures.push('the import report could not be read');
    else {
      const differences = importDifferences(m.import.expected, m.import.reported);
      if (differences.length > 0) {
        failures.push(`the import report differs (${differences.join('; ')})`);
      }
    }
  }

  if (m.latency === undefined) failures.push('the latency was not measured');
  else {
    const { client, server } = m.latency;
    if (server.lines === 0) failures.push('no request line of the latency phase was found');
    else if (server.lines < THRESHOLDS.serverLinesShare * client.redirected) {
      failures.push(
        `only ${server.lines} request lines were found for ${client.redirected} redirects ` +
          '(at least 95 % needed)',
      );
    } else if (server.p95Ms >= THRESHOLDS.p95Ms) {
      failures.push(`the server p95 is ${server.p95Ms.toFixed(1)} ms (limit: under 50 ms)`);
    }
    if (client.p95Ms >= THRESHOLDS.p95Ms) {
      failures.push(`the client p95 is ${client.p95Ms.toFixed(1)} ms (limit: under 50 ms)`);
    }
    if (client.failed > 0) failures.push(`${client.failed} requests of the latency phase failed`);
  }

  if (m.load === undefined) failures.push('the load phase did not run');
  else {
    // A failed request answered other than expected (302 or 200) or got no answer.
    const { redirects, publicStats, linkLists } = m.load;
    const sent = redirects.sent + publicStats.sent + linkLists.sent;
    const failed = redirects.failed + publicStats.failed + linkLists.failed;
    if (sent === 0) failures.push('the load phase sent no request');
    else if (failed > THRESHOLDS.loadFailedShare * sent) {
      failures.push(`${failed} of ${sent} requests of the load phase failed (limit: 1 %)`);
    }
  }

  for (const service of MEASURED_SERVICES) {
    const container = m.containers.find((entry) => entry.service === service);
    if (container === undefined) {
      failures.push(`no memory figure for ${service}`);
      continue;
    }
    if (container.oomKilled) failures.push(`${service} was killed for lack of memory`);
    if (container.restartCount > 0) {
      failures.push(`${service} restarted ${container.restartCount} times`);
    }
  }
  const sum = peakSum(m.containers);
  if (sum > THRESHOLDS.peakSumMb) {
    failures.push(`the memory peaks add up to ${sum.toFixed(0)} MiB (limit: 1,536 MiB)`);
  }
  return { passed: failures.length === 0, failures, peakSumMb: sum };
}

/** Where and when the check ran; nothing of it is secret. */
export interface CheckEnvironment {
  date: string;
  commit: string;
  dockerVersion: string;
  kernelVersion: string;
  cpus: number;
  memoryMb: number;
}

export interface ReleaseCheckResult {
  passed: boolean;
  failures: string[];
  thresholds: typeof THRESHOLDS;
  version: string;
  imageId: string;
  environment: CheckEnvironment;
  healthVersion: string | null;
  runningImageId: string | null;
  peakSumMb: number;
  import: ReleaseCheckMeasurements['import'] | null;
  latency: ReleaseCheckMeasurements['latency'] | null;
  load: ReleaseCheckMeasurements['load'] | null;
  containers: ContainerMeasurement[];
  error: string | null;
}

const pickClient = (value: ClientLatency): ClientLatency => ({
  sent: value.sent,
  redirected: value.redirected,
  failed: value.failed,
  ...(value.outcomes === undefined
    ? {}
    : {
        outcomes: Object.fromEntries(
          Object.entries(value.outcomes).filter(([key]) => /^(\d{3}|error)$/.test(key)),
        ),
      }),
  p50Ms: value.p50Ms,
  p95Ms: value.p95Ms,
  maxMs: value.maxMs,
});
const pickCalls = (value: CallCounts): CallCounts => ({ sent: value.sent, failed: value.failed });
const pickFigures = (value: ImportFigures): ImportFigures => ({
  linksRead: value.linksRead,
  linksImported: value.linksImported,
  linksRenamed: value.linksRenamed,
  linksSkipped: value.linksSkipped,
  skipped: Object.fromEntries(
    Object.entries(value.skipped).map(([reason, count]) => [reason, count]),
  ),
  clicksEvents: value.clicksEvents,
  clicksDaily: value.clicksDaily,
  clicksTotalsOnly: value.clicksTotalsOnly,
  clicksSkippedLinks: value.clicksSkippedLinks,
  clicksOrphan: value.clicksOrphan,
  totalsRaised: value.totalsRaised,
});

/**
 * The result as it is written: named fields copied one by one, so that nothing else the check
 * held (a token, a password, a key, a log line) can travel along.
 */
export function buildResult(
  m: ReleaseCheckMeasurements,
  verdict: Verdict,
  environment: CheckEnvironment,
): ReleaseCheckResult {
  return {
    passed: verdict.passed,
    failures: [...verdict.failures],
    thresholds: {
      p95Ms: THRESHOLDS.p95Ms,
      peakSumMb: THRESHOLDS.peakSumMb,
      loadFailedShare: THRESHOLDS.loadFailedShare,
      serverLinesShare: THRESHOLDS.serverLinesShare,
    },
    version: m.version,
    imageId: m.imageId,
    environment: {
      date: environment.date,
      commit: environment.commit,
      dockerVersion: environment.dockerVersion,
      kernelVersion: environment.kernelVersion,
      cpus: environment.cpus,
      memoryMb: environment.memoryMb,
    },
    healthVersion: m.healthVersion ?? null,
    runningImageId: m.runningImageId ?? null,
    peakSumMb: verdict.peakSumMb,
    import:
      m.import === undefined
        ? null
        : {
            exitCode: m.import.exitCode,
            durationMs: m.import.durationMs,
            expected: pickFigures(m.import.expected),
            ...(m.import.reported === undefined
              ? {}
              : { reported: pickFigures(m.import.reported) }),
          },
    latency:
      m.latency === undefined
        ? null
        : {
            client: pickClient(m.latency.client),
            server: {
              lines: m.latency.server.lines,
              p50Ms: m.latency.server.p50Ms,
              p95Ms: m.latency.server.p95Ms,
              maxMs: m.latency.server.maxMs,
            },
          },
    load:
      m.load === undefined
        ? null
        : {
            durationSeconds: m.load.durationSeconds,
            ...(m.load.elapsedSeconds === undefined
              ? {}
              : { elapsedSeconds: m.load.elapsedSeconds }),
            redirects: pickClient(m.load.redirects),
            publicStats: pickCalls(m.load.publicStats),
            linkLists: pickCalls(m.load.linkLists),
          },
    containers: m.containers.map((container) => ({
      service: container.service,
      peakMb: container.peakMb,
      sampledMaxMb: container.sampledMaxMb,
      peakSource: container.peakSource,
      oomKilled: container.oomKilled,
      restartCount: container.restartCount,
    })),
    error: m.error ?? null,
  };
}

/** Replaces every occurrence of each secret (of at least four characters) with `[redacted]`. */
export function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) result = result.split(secret).join('[redacted]');
  }
  return result;
}

const ms = (value: number): string => `${value.toFixed(1)} ms`;
const mb = (value: number): string => `${Math.round(value).toLocaleString('en-US')} MiB`;
const verdictOf = (ok: boolean): string => (ok ? 'pass' : 'fail');

/** The short Markdown summary for the release notes. */
export function formatSummary(result: ReleaseCheckResult): string {
  const server = result.latency?.server;
  const client = result.latency?.client;
  const load = result.load ?? null;
  const loadSent =
    load === null ? 0 : load.redirects.sent + load.publicStats.sent + load.linkLists.sent;
  const loadFailed =
    load === null ? 0 : load.redirects.failed + load.publicStats.failed + load.linkLists.failed;
  const killed = result.containers.filter((c) => c.oomKilled).map((c) => c.service);
  const restarted = result.containers.filter((c) => c.restartCount > 0).map((c) => c.service);
  const imported = result.import;
  const matches =
    imported?.reported !== undefined &&
    imported.exitCode === 0 &&
    importDifferences(imported.expected, imported.reported).length === 0;
  const rows: [string, string, string, boolean][] = [
    [
      'Redirect p95 at the server',
      server === undefined ? 'not measured' : ms(server.p95Ms),
      'under 50 ms',
      server !== undefined &&
        client !== undefined &&
        server.lines > 0 &&
        server.lines >= THRESHOLDS.serverLinesShare * client.redirected &&
        server.p95Ms < THRESHOLDS.p95Ms,
    ],
    [
      'Redirect p95 through Caddy',
      client === undefined ? 'not measured' : ms(client.p95Ms),
      'under 50 ms',
      client !== undefined && client.p95Ms < THRESHOLDS.p95Ms,
    ],
    [
      'Failed requests (latency phase)',
      client === undefined ? 'not measured' : `${client.failed} of ${client.sent}`,
      'none',
      client !== undefined && client.failed === 0,
    ],
    [
      'Failed requests (load phase)',
      load === null ? 'not run' : `${loadFailed} of ${loadSent}`,
      'at most 1 %',
      load !== null && loadSent > 0 && loadFailed <= THRESHOLDS.loadFailedShare * loadSent,
    ],
    [
      'Memory peaks added up',
      mb(result.peakSumMb),
      'at most 1,536 MiB',
      result.peakSumMb <= THRESHOLDS.peakSumMb &&
        MEASURED_SERVICES.every((service) => result.containers.some((c) => c.service === service)),
    ],
    [
      'Out-of-memory kills and restarts',
      killed.length + restarted.length === 0
        ? 'none'
        : [...killed.map((s) => `${s} killed`), ...restarted.map((s) => `${s} restarted`)].join(
            ', ',
          ),
      'none',
      killed.length + restarted.length === 0,
    ],
    [
      'Test import report',
      imported === null ? 'not run' : matches ? 'matches' : 'differs',
      'matches the generated data',
      matches,
    ],
  ];
  const lines = [
    `## Release check of ${result.version}: ${result.passed ? 'passed' : 'failed'}`,
    '',
    `Image \`${result.imageId}\`, ${result.environment.date}, commit \`${result.environment.commit}\`, ` +
      `Docker ${result.environment.dockerVersion}, kernel ${result.environment.kernelVersion}, ` +
      `${result.environment.cpus} CPUs, ${mb(result.environment.memoryMb)}. ` +
      'The Compose limits of the release (512 MiB for the application and the database, ' +
      '128 MiB for Caddy) with one CPU per service.',
    '',
    '| Check | Measured | Limit | Result |',
    '|---|---|---|---|',
    ...rows.map(
      ([check, measured, limit, ok]) => `| ${check} | ${measured} | ${limit} | ${verdictOf(ok)} |`,
    ),
    '',
    '| Container | Peak memory | Highest sample |',
    '|---|---|---|',
    ...result.containers.map((c) => `| ${c.service} | ${mb(c.peakMb)} | ${mb(c.sampledMaxMb)} |`),
  ];
  if (result.failures.length > 0) {
    lines.push('', 'Failures:', '', ...result.failures.map((failure) => `- ${failure}`));
  }
  return `${lines.join('\n')}\n`;
}

/** The two result files, `result.json` and `result.md`, with every known secret removed. */
export function resultFiles(
  result: ReleaseCheckResult,
  secrets: readonly string[],
): { json: string; markdown: string } {
  return {
    json: redact(`${JSON.stringify(result, null, 2)}\n`, secrets),
    markdown: redact(formatSummary(result), secrets),
  };
}

const REPORT_LABELS: Record<Exclude<keyof ImportFigures, 'skipped' | 'linksRenamed'>, string> = {
  linksRead: 'Links read',
  linksImported: 'Links imported',
  linksSkipped: 'Links skipped',
  clicksEvents: 'Clicks imported as events',
  clicksDaily: 'Clicks folded into daily counts',
  clicksTotalsOnly: 'Clicks only in link totals',
  clicksSkippedLinks: 'Clicks of skipped links',
  clicksOrphan: 'Orphan clicks',
  totalsRaised: 'Totals raised above YOURLS',
};

/**
 * The figures of the importer's text report (`formatReport` of the importer), or `undefined` when
 * a line is missing.
 */
export function parseImportReport(report: string): ImportFigures | undefined {
  const lines = report.split('\n');
  const lineOf = (label: string): string | undefined =>
    lines.find((line) => line.startsWith(`${label} `));
  const numberAfter = (label: string): number | undefined => {
    const found = /^\s*([\d,]+)/.exec(lineOf(label)?.slice(label.length) ?? '');
    return found?.[1] === undefined ? undefined : Number(found[1].replaceAll(',', ''));
  };
  const figures: Partial<ImportFigures> = {};
  for (const [key, label] of Object.entries(REPORT_LABELS) as [
    keyof typeof REPORT_LABELS,
    string,
  ][]) {
    const value = numberAfter(label);
    if (value === undefined) return undefined;
    figures[key] = value;
  }
  const imported = lineOf(REPORT_LABELS.linksImported) ?? '';
  figures.linksRenamed = Number(
    /\(of which renamed: ([\d,]+)\)/.exec(imported)?.[1]?.replaceAll(',', '') ?? 0,
  );
  // After the count, the reasons: `url_scheme 10, keyword_taken 2`.
  const reasons = (lineOf(REPORT_LABELS.linksSkipped) ?? '')
    .slice(REPORT_LABELS.linksSkipped.length)
    .replace(/^\s*[\d,]+/, '');
  const skipped: Record<string, number> = {};
  for (const match of reasons.matchAll(/([a-z_]+) (\d+)/g)) {
    skipped[match[1] ?? ''] = Number(match[2]);
  }
  figures.skipped = skipped;
  return figures as ImportFigures;
}
