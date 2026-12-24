// The release check (docs/design/M5-importer-and-release.md, "Release check"; ADR 0030):
//   pnpm release:check --version 1.0.0 --image <local image id> [--out release-check]
// It starts the image with the shipped Compose files and their limits (plus one CPU per service),
// imports a generated YOURLS database and compares the report with the expected numbers, measures
// redirect latency through Caddy and at the server, puts the stack under load while it samples
// memory, and writes result.json and result.md. It exits 0 when every limit holds, else 1. The
// stack is always removed at the end, also after a failure, a time-out or an interrupt.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';
import { generateYourlsData, YOURLS_DDL } from '../src/server/test/yourls-data.js';
import { measureLatency, percentile, type LatencyResult } from './latency.js';
import {
  buildResult,
  evaluateReleaseCheck,
  MEASURED_SERVICES,
  parseImportReport,
  resultFiles,
  type CallCounts,
  type CheckEnvironment,
  type ClientLatency,
  type ContainerMeasurement,
  type ReleaseCheckMeasurements,
} from './release-check/evaluate.js';
import {
  CheckError,
  composeArgs,
  IMAGE_NAME,
  IMPORT_CONTAINER,
  interruptHandler,
  newSecrets,
  parseContainerState,
  PROJECT,
  readMemoryPeak,
  redirectDurations,
  requestLines,
  run,
  runOrFail,
  setupTokenOf,
  sleep,
  stackEnvironment,
  startMemorySampler,
  STATE_FORMAT,
  type StackSecrets,
} from './release-check/stack.js';

const BASE_URL = 'http://localhost';
const ORIGIN = 'http://localhost';
const OWNER = 'admin';
const TOTAL_LIMIT_MS = 30 * 60_000;
const DATA_SIZES = { links: 5000, clicks: 200_000, days: 400 };
const LATENCY_KEYWORDS = 1000;
const LOAD_SECONDS = 300;

export interface CheckArgs {
  version: string;
  image: string;
  out: string;
}

const versionPattern = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** The arguments, or a usage message. */
export function parseCheckArgs(argv: readonly string[]): CheckArgs | { usage: string } {
  const usage =
    'usage: pnpm release:check --version <x.y.z> --image <local image id> [--out release-check]';
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index] ?? '';
    // pnpm passes a `--` through to the script.
    if (name === '--') continue;
    const value = argv[index + 1];
    if (!['--version', '--image', '--out'].includes(name) || value === undefined) return { usage };
    if (values.has(name)) return { usage };
    values.set(name, value);
    index += 1;
  }
  const version = values.get('--version');
  const image = values.get('--image');
  if (version === undefined || image === undefined || !versionPattern.test(version)) {
    return { usage };
  }
  return { version, image, out: values.get('--out') ?? 'release-check' };
}

function client(result: LatencyResult): ClientLatency {
  return {
    sent: result.sent,
    redirected: result.redirected,
    failed: result.failed,
    outcomes: result.outcomes,
    p50Ms: result.p50Ms,
    p95Ms: result.p95Ms,
    maxMs: result.maxMs,
  };
}

interface Session {
  key: string;
  cookie: string;
}

class ReleaseCheck {
  private readonly controller = new AbortController();
  private readonly secrets: StackSecrets = newSecrets();
  private readonly adminPassword = randomBytes(24).toString('hex');
  private readonly readerPassword = randomBytes(24).toString('hex');
  /** Values found during the run (token, key, session) that no result may hold. */
  private readonly found: string[] = [];
  private readonly env: NodeJS.ProcessEnv;
  /** Started once a leftover stack is gone, so that none of its figures count. */
  private sampler: ReturnType<typeof startMemorySampler> | undefined;
  /** Removals of the stack under way; signals are ignored meanwhile. */
  private removals = 0;
  private importPeakMb: number | undefined;
  readonly measurements: ReleaseCheckMeasurements;

  constructor(private readonly args: CheckArgs) {
    this.env = stackEnvironment(args.version, this.secrets);
    this.measurements = { version: args.version, imageId: args.image, containers: [] };
  }

  get secretValues(): string[] {
    return [
      this.secrets.postgresPassword,
      this.secrets.appPassword,
      this.secrets.yourlsRootPassword,
      this.adminPassword,
      this.readerPassword,
      ...this.found,
    ];
  }

  get cleaningUp(): boolean {
    return this.removals > 0;
  }

  abort(reason: string): void {
    if (!this.controller.signal.aborted) this.controller.abort(new CheckError(reason));
  }

  /** Runs `work` with its own time limit and the check's; a limit or an interrupt fails it. */
  private async phase<T>(
    what: string,
    limitMs: number,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(limitMs)]);
    return new Promise<T>((resolvePhase, rejectPhase) => {
      const onAbort = (): void => {
        const reason: unknown = this.controller.signal.reason;
        rejectPhase(
          reason instanceof CheckError
            ? reason
            : new CheckError(`${what} took longer than ${Math.round(limitMs / 1000)} s`),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      work(signal)
        .then(resolvePhase, (error: unknown) => {
          if (!(error instanceof CheckError)) {
            // The kind of error only: a driver's message can carry a host or a user name.
            const code = (error as { code?: unknown }).code;
            console.error(
              `release check: ${what}: ${error instanceof Error ? error.name : 'error'}` +
                (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? ` ${code}` : ''),
            );
          }
          rejectPhase(error instanceof CheckError ? error : new CheckError(`${what} failed`));
        })
        .finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  private compose(
    args: readonly string[],
    timeoutMs: number,
    signal?: AbortSignal,
    detached = false,
  ) {
    return run('docker', composeArgs(args), {
      timeoutMs,
      env: this.env,
      detached,
      ...(signal === undefined ? {} : { signal }),
    });
  }

  private async containerId(service: string, signal?: AbortSignal): Promise<string> {
    const result = await this.compose(['ps', '-aq', service], 30_000, signal);
    const id = result.stdout.trim().split('\n')[0] ?? '';
    if (result.code !== 0 || id === '') throw new CheckError(`no ${service} container`);
    return id;
  }

  private async request(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      cookie?: string;
      key?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { Origin: ORIGIN };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.cookie !== undefined) headers['Cookie'] = init.cookie;
    if (init.key !== undefined) headers['Authorization'] = `Bearer ${init.key}`;
    return fetch(new URL(path, BASE_URL), {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      redirect: 'manual',
      signal: AbortSignal.any([init.signal ?? this.controller.signal, AbortSignal.timeout(30_000)]),
    });
  }

  async run(): Promise<void> {
    // A run that was cut short (a second interrupt, a lost runner) may have left its stack.
    await this.removeStack();
    this.controller.signal.throwIfAborted();
    this.sampler = startMemorySampler(PROJECT);

    const imageId = (
      await runOrFail(
        'the image given with --image was not found',
        'docker',
        ['image', 'inspect', '--format', '{{.Id}}', this.args.image],
        { timeoutMs: 30_000 },
      )
    ).trim();
    this.measurements.imageId = imageId;
    await runOrFail(
      'the image could not be tagged',
      'docker',
      ['tag', imageId, `${IMAGE_NAME}:${this.args.version}`],
      { timeoutMs: 30_000 },
    );

    // 1. Start, set up, sign in and create a key.
    const session = await this.phase('starting the stack', 6 * 60_000, (signal) =>
      this.start(signal),
    );

    // 2. Version and image.
    await this.phase('checking the version', 60_000, (signal) => this.checkVersion(signal));

    // 3. Import a generated YOURLS database.
    const keywords = await this.phase('the test import', 18 * 60_000, (signal) =>
      this.importData(signal),
    );

    // 4. Latency through Caddy and at the server.
    await this.phase('the latency phase', 3 * 60_000, (signal) =>
      this.latency(keywords.slice(0, LATENCY_KEYWORDS), signal),
    );

    // 5. Load while memory is sampled.
    await this.phase('the load phase', LOAD_SECONDS * 1000 + 2 * 60_000, (signal) =>
      this.load(keywords.slice(0, LATENCY_KEYWORDS), session, signal),
    );
  }

  private async start(signal: AbortSignal): Promise<Session> {
    const up = await this.compose(['up', '-d', '--wait', '--wait-timeout', '300'], 330_000, signal);
    if (up.code !== 0) throw new CheckError('the stack did not become healthy');
    const logs = await this.compose(['logs', '--no-log-prefix', 'shortforge'], 60_000, signal);
    const token = setupTokenOf(logs.stdout);
    if (token === undefined) throw new CheckError('no setup token in the logs');
    this.found.push(token);

    const setup = await this.request('/api/v1/setup', {
      method: 'POST',
      body: { token, siteName: 'Release check', username: OWNER, password: this.adminPassword },
    });
    if (setup.status !== 201) throw new CheckError(`setup answered ${setup.status}`);
    const signIn = await this.request('/api/v1/session', {
      method: 'POST',
      body: { username: OWNER, password: this.adminPassword },
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0] ?? '')
      .find((value) => value.startsWith('sf_session='));
    if (signIn.status !== 201 || cookie === undefined) {
      throw new CheckError(`sign-in answered ${signIn.status}`);
    }
    this.found.push(cookie, cookie.slice('sf_session='.length));
    const created = await this.request('/api/v1/me/api-keys', {
      method: 'POST',
      cookie,
      body: { name: 'release-check', currentPassword: this.adminPassword },
    });
    if (created.status !== 201) throw new CheckError(`key creation answered ${created.status}`);
    const { key } = (await created.json()) as { key: string };
    this.found.push(key);
    return { key, cookie };
  }

  private async checkVersion(signal: AbortSignal): Promise<void> {
    const health = await this.request('/healthz');
    const body = (await health.json()) as { version?: unknown };
    this.measurements.healthVersion = typeof body.version === 'string' ? body.version : '';
    const state = parseContainerState(
      await runOrFail(
        'the shortforge container could not be inspected',
        'docker',
        ['inspect', '--format', STATE_FORMAT, await this.containerId('shortforge', signal)],
        { timeoutMs: 30_000, signal },
      ),
    );
    this.measurements.runningImageId = state?.imageId ?? '';
    if (
      this.measurements.healthVersion !== this.args.version ||
      this.measurements.runningImageId !== this.measurements.imageId
    ) {
      throw new CheckError('the running stack is not the version or the image under test');
    }
  }

  /** Loads the generated data into yourls-db, runs the import and reads its report. */
  private async importData(signal: AbortSignal): Promise<string[]> {
    const data = generateYourlsData(1, DATA_SIZES, { now: new Date() });
    const port = await this.compose(['port', 'yourls-db', '3306'], 30_000, signal);
    const published = /:(\d+)\s*$/.exec(port.stdout.trim())?.[1];
    if (port.code !== 0 || published === undefined) {
      throw new CheckError('the YOURLS database has no published port');
    }
    const admin = await createConnection({
      host: '127.0.0.1',
      port: Number(published),
      user: 'root',
      password: this.secrets.yourlsRootPassword,
    });
    try {
      await admin.query('CREATE DATABASE yourls CHARACTER SET utf8mb4');
      await admin.query('USE yourls');
      await admin.query("SET SESSION sql_mode = ''");
      for (const statement of YOURLS_DDL('yourls_')) await admin.query(statement);
      for (let start = 0; start < data.links.length; start += 1000) {
        await admin.query(
          'INSERT INTO yourls_url (keyword, url, title, timestamp, ip, clicks) VALUES ?',
          [
            data.links
              .slice(start, start + 1000)
              .map((link) => [
                link.keyword,
                link.url,
                link.title ?? null,
                link.timestamp,
                '203.0.113.9',
                link.clicks ?? 0,
              ]),
          ],
        );
      }
      for (let start = 0; start < data.clicks.length; start += 2000) {
        await admin.query(
          'INSERT INTO yourls_log (click_time, shorturl, referrer, user_agent, ip_address, country_code) VALUES ?',
          [
            data.clicks
              .slice(start, start + 2000)
              .map((click) => [
                click.clickTime,
                click.shorturl,
                click.referrer ?? '',
                click.userAgent ?? '',
                click.ipAddress ?? '',
                click.countryCode ?? '',
              ]),
          ],
        );
      }
      // The reader the README asks for: SELECT on the two tables, nothing else.
      await admin.query("CREATE USER 'reader'@'%' IDENTIFIED BY ?", [this.readerPassword]);
      await admin.query("GRANT SELECT ON yourls.yourls_url TO 'reader'@'%'");
      await admin.query("GRANT SELECT ON yourls.yourls_log TO 'reader'@'%'");
    } finally {
      await admin.end().catch(() => undefined);
    }

    const started = Date.now();
    let polling = true;
    const poll = (async () => {
      while (polling && !signal.aborted) {
        const peak = await readMemoryPeak(IMPORT_CONTAINER, signal);
        if (peak !== undefined) this.importPeakMb = Math.max(this.importPeakMb ?? 0, peak);
        await sleep(1000, signal);
      }
    })();
    const result = await run(
      'docker',
      composeArgs([
        'run',
        '--name',
        IMPORT_CONTAINER,
        '-T',
        '-e',
        'YOURLS_MYSQL_URL',
        '-e',
        'YOURLS_MYSQL_PASSWORD',
        'shortforge',
        'import-yourls',
        '--owner',
        OWNER,
      ]),
      {
        timeoutMs: 17 * 60_000,
        signal,
        env: {
          ...this.env,
          YOURLS_MYSQL_URL: 'mysql://reader@yourls-db:3306/yourls',
          YOURLS_MYSQL_PASSWORD: this.readerPassword,
        },
      },
    );
    polling = false;
    await poll;
    const durationMs = Date.now() - started;
    const inspected = await run('docker', ['inspect', '--format', STATE_FORMAT, IMPORT_CONTAINER], {
      timeoutMs: 30_000,
    });
    const state = parseContainerState(inspected.stdout);
    const samples = this.sampler?.samples.highest.get(IMPORT_CONTAINER) ?? 0;
    this.measurements.containers.push({
      service: 'import',
      peakMb: Math.max(this.importPeakMb ?? 0, samples),
      sampledMaxMb: samples,
      peakSource: this.importPeakMb === undefined ? 'samples' : 'cgroup',
      oomKilled: state?.oomKilled ?? false,
      restartCount: state?.restartCount ?? 0,
    });
    const reported = parseImportReport(result.stdout);
    this.measurements.import = {
      exitCode: state?.exitCode ?? result.code,
      durationMs,
      expected: data.expected,
      ...(reported === undefined ? {} : { reported }),
    };
    await run('docker', ['rm', '-f', IMPORT_CONTAINER], { timeoutMs: 60_000 });
    return data.keywords;
  }

  private async latency(keywords: string[], signal: AbortSignal): Promise<void> {
    // Ten seconds of warm-up that are not measured.
    await measureLatency({
      baseUrl: BASE_URL,
      keywords,
      ratePerSecond: 50,
      durationSeconds: 10,
      maxInFlight: 20,
      signal,
    });
    const from = Date.now();
    const result = await measureLatency({
      baseUrl: BASE_URL,
      keywords,
      ratePerSecond: 50,
      durationSeconds: 60,
      maxInFlight: 20,
      signal,
    });
    const to = Date.now();
    await sleep(2000, signal);
    const logs = await this.compose(
      ['logs', '--no-log-prefix', '--since', new Date(from - 5000).toISOString(), 'shortforge'],
      120_000,
      signal,
    );
    const durations = redirectDurations(requestLines(logs.stdout), from, to + 2000);
    this.measurements.latency = {
      client: client(result),
      server: {
        lines: durations.length,
        p50Ms: percentile(durations, 0.5),
        p95Ms: percentile(durations, 0.95),
        maxMs: durations.at(-1) ?? 0,
      },
    };
  }

  /**
   * Calls `call` every `everyMs` until `until` or until `signal` aborts; counts the answers other
   * than 200 as failed.
   */
  private async repeat(
    everyMs: number,
    until: number,
    signal: AbortSignal,
    call: (index: number) => Promise<Response>,
  ): Promise<CallCounts> {
    const counts: CallCounts = { sent: 0, failed: 0 };
    const pending: Promise<void>[] = [];
    for (let index = 0; Date.now() < until && !signal.aborted; index += 1) {
      counts.sent += 1;
      pending.push(
        call(index).then(
          async (response) => {
            await response.arrayBuffer();
            if (response.status !== 200) counts.failed += 1;
          },
          () => {
            counts.failed += 1;
          },
        ),
      );
      await sleep(everyMs, signal);
    }
    await Promise.all(pending);
    return counts;
  }

  private async load(keywords: string[], session: Session, signal: AbortSignal): Promise<void> {
    const started = Date.now();
    const until = started + LOAD_SECONDS * 1000;
    const [redirects, publicStats, linkLists] = await Promise.all([
      measureLatency({
        baseUrl: BASE_URL,
        keywords,
        ratePerSecond: 100,
        durationSeconds: LOAD_SECONDS,
        maxInFlight: 20,
        signal,
      }),
      this.repeat(1000, until, signal, (index) =>
        this.request(`/api/v1/public/stats/${keywords[index % keywords.length] ?? ''}`, { signal }),
      ),
      this.repeat(500, until, signal, () =>
        this.request('/api/v1/links', { key: session.key, signal }),
      ),
    ]);
    this.measurements.load = {
      durationSeconds: LOAD_SECONDS,
      elapsedSeconds: Math.round((Date.now() - started) / 1000),
      redirects: client(redirects),
      publicStats,
      linkLists,
    };
  }

  /** The peaks and states of the long-running containers; the import's are read after its run. */
  async readContainers(): Promise<void> {
    for (const service of ['shortforge', 'db', 'caddy'] as const) {
      let id: string;
      try {
        id = await this.containerId(service);
      } catch {
        continue;
      }
      const state = parseContainerState(
        (await run('docker', ['inspect', '--format', STATE_FORMAT, id], { timeoutMs: 30_000 }))
          .stdout,
      );
      const peak = await readMemoryPeak(id);
      const samples = this.sampler?.samples.highest.get(`${PROJECT}-${service}-1`) ?? 0;
      const measurement: ContainerMeasurement = {
        service,
        peakMb: Math.max(peak ?? 0, samples),
        sampledMaxMb: samples,
        peakSource: peak === undefined ? 'samples' : 'cgroup',
        oomKilled: state?.oomKilled ?? false,
        restartCount: state?.restartCount ?? 0,
      };
      this.measurements.containers.push(measurement);
    }
    this.measurements.containers.sort(
      (a, b) => MEASURED_SERVICES.indexOf(a.service) - MEASURED_SERVICES.indexOf(b.service),
    );
  }

  /** Removes the import container and the stack with its volumes; signals wait meanwhile. */
  private async removeStack(): Promise<void> {
    this.removals += 1;
    try {
      await run('docker', ['rm', '-f', IMPORT_CONTAINER], { timeoutMs: 60_000, detached: true });
      const down = await this.compose(['down', '-v', '--remove-orphans'], 180_000, undefined, true);
      if (down.code !== 0) console.error('release check: docker compose down failed');
    } finally {
      this.removals -= 1;
    }
  }

  /** Stops the memory samples and removes the stack. */
  async cleanUp(): Promise<void> {
    this.sampler?.stop();
    await this.removeStack();
  }
}

function environment(): CheckEnvironment {
  const quiet = (command: string, args: string[]): string => {
    try {
      return execFileSync(command, args, { encoding: 'utf8', timeout: 30_000 }).trim();
    } catch {
      return 'unknown';
    }
  };
  return {
    date: new Date().toISOString(),
    commit: process.env['GITHUB_SHA'] ?? quiet('git', ['rev-parse', 'HEAD']),
    dockerVersion: quiet('docker', ['version', '--format', '{{.Server.Version}}']),
    kernelVersion: quiet('docker', ['info', '--format', '{{.KernelVersion}}']),
    cpus: cpus().length,
    memoryMb: Math.round(totalmem() / 1_048_576),
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseCheckArgs(argv);
  if ('usage' in args) {
    console.error(args.usage);
    return 2;
  }
  const check = new ReleaseCheck(args);
  const timer = setTimeout(
    () => check.abort('the check ran longer than 30 minutes'),
    TOTAL_LIMIT_MS,
  );
  const onSignal = interruptHandler({
    abort: () => check.abort('the check was interrupted'),
    cleaningUp: () => check.cleaningUp,
    exit: (code) => process.exit(code),
    log: (message) => console.error(message),
  });
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await check.run();
  } catch (error) {
    check.measurements.error =
      error instanceof CheckError ? error.message : 'an unexpected error stopped the check';
  } finally {
    clearTimeout(timer);
    await check.readContainers().catch(() => undefined);
    await check.cleanUp();
  }
  const verdict = evaluateReleaseCheck(check.measurements);
  const result = buildResult(check.measurements, verdict, environment());
  const { json, markdown } = resultFiles(result, check.secretValues);
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  writeFileSync(resolve(out, 'result.json'), json);
  writeFileSync(resolve(out, 'result.md'), markdown);
  console.log(markdown);
  console.log(`Results: ${out}/result.json and result.md`);
  return verdict.passed ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.argv.slice(2)));
}
