// The Docker side of the release check: running commands with time limits, the Compose stack of
// the shipped files, the memory samples, the request lines of the logs and the clean-up. The
// passwords of the stack live in memory and in the environment of the docker processes only.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const PROJECT = 'sf-release';
export const IMPORT_CONTAINER = 'sf-release-import';
export const IMAGE_NAME = 'ghcr.io/kaandroids/shortforge';
export const COMPOSE_FILES = ['compose.yaml', 'compose.caddy.yaml', 'compose.release-check.yaml'];

export interface Exec {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  input?: string;
  /**
   * Runs the command in its own process group, so that a Ctrl-C in the terminal, which reaches
   * the whole foreground group, does not cut it short (used for removing the stack).
   */
  detached?: boolean;
}

/** Runs a command to its end, killed after `timeoutMs` or when `signal` aborts. Never throws. */
export function run(command: string, args: readonly string[], options: RunOptions): Promise<Exec> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: options.timeoutMs,
      detached: options.detached ?? false,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (error) => err.push(Buffer.from(error.name)));
    child.on('close', (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      }),
    );
    child.stdin.end(options.input ?? '');
  });
}

/** Runs a command and answers its stdout; a failure is an error with a fixed text. */
export async function runOrFail(
  what: string,
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<string> {
  const result = await run(command, args, options);
  if (result.code !== 0) throw new CheckError(what);
  return result.stdout;
}

/** A failure of the check. Its message is a fixed text of the check: no output, no secret. */
export class CheckError extends Error {
  override name = 'CheckError';
}

/**
 * The variables Compose reads from the environment for the shipped files. The check sets each of
 * them itself, so that neither the caller's shell nor a `.env` of the checkout changes the run.
 */
const COMPOSE_VARIABLES = [
  'PUBLIC_URL',
  'DATABASE_URL',
  'SITE_TIMEZONE',
  'CLICK_RETENTION_DAYS',
  'PUBLIC_STATS',
  'ALLOW_DUPLICATE_URLS',
  'KEYWORD_LENGTH',
  'TRUST_PROXY',
  'CORS_ORIGINS',
  'HOME_URL',
  'LOG_LEVEL',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'POSTGRES_DB',
  'SHORTFORGE_DB_USER',
  'SHORTFORGE_DB_PASSWORD',
  'SHORTFORGE_VERSION',
  'SHORTFORGE_DOMAIN',
  'YOURLS_NETWORK',
  'YOURLS_MYSQL_URL',
  'YOURLS_MYSQL_PASSWORD',
  'RELEASE_CHECK_YOURLS_PASSWORD',
] as const;

export interface StackSecrets {
  postgresPassword: string;
  appPassword: string;
  yourlsRootPassword: string;
}

export function newSecrets(): StackSecrets {
  const hex = (): string => randomBytes(32).toString('hex');
  return { postgresPassword: hex(), appPassword: hex(), yourlsRootPassword: hex() };
}

/**
 * The environment of every docker call: the caller's, without any variable Compose would read,
 * plus the stack's own values. Every optional setting is empty, which means its default.
 */
export function stackEnvironment(
  version: string,
  secrets: StackSecrets,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of COMPOSE_VARIABLES) delete env[name];
  return {
    ...env,
    PUBLIC_URL: 'http://localhost',
    SHORTFORGE_DOMAIN: 'http://localhost',
    SHORTFORGE_VERSION: version,
    POSTGRES_USER: 'postgres',
    POSTGRES_PASSWORD: secrets.postgresPassword,
    POSTGRES_DB: 'shortforge',
    SHORTFORGE_DB_USER: 'shortforge',
    SHORTFORGE_DB_PASSWORD: secrets.appPassword,
    RELEASE_CHECK_YOURLS_PASSWORD: secrets.yourlsRootPassword,
    SITE_TIMEZONE: '',
    CLICK_RETENTION_DAYS: '',
    PUBLIC_STATS: '',
    ALLOW_DUPLICATE_URLS: '',
    KEYWORD_LENGTH: '',
    CORS_ORIGINS: '',
    HOME_URL: '',
    LOG_LEVEL: '',
  };
}

/** `docker compose` with the project, the shipped files and no `.env` file of the checkout. */
export function composeArgs(args: readonly string[]): string[] {
  return [
    'compose',
    '-p',
    PROJECT,
    '--project-directory',
    ROOT,
    '--env-file',
    '/dev/null',
    ...COMPOSE_FILES.flatMap((file) => ['-f', file]),
    ...args,
  ];
}

export interface ContainerState {
  imageId: string;
  oomKilled: boolean;
  restartCount: number;
  exitCode: number;
}

export function parseContainerState(text: string): ContainerState | undefined {
  const [image, oom, restarts, exit] = text.trim().split(' ');
  if (image === undefined || oom === undefined || restarts === undefined || exit === undefined) {
    return undefined;
  }
  return {
    imageId: image,
    oomKilled: oom === 'true',
    restartCount: Number(restarts),
    exitCode: Number(exit),
  };
}

export const STATE_FORMAT = '{{.Image}} {{.State.OOMKilled}} {{.RestartCount}} {{.State.ExitCode}}';

const UNITS: Record<string, number> = {
  B: 1 / 1_048_576,
  KiB: 1 / 1024,
  MiB: 1,
  GiB: 1024,
  kB: 1000 / 1_048_576,
  KB: 1000 / 1_048_576,
  MB: 1_000_000 / 1_048_576,
  GB: 1_000_000_000 / 1_048_576,
};

/** The used part of a `docker stats` memory column (`123.4MiB / 512MiB`) in MiB. */
export function parseMemUsage(text: string): number | undefined {
  const found = /^\s*([\d.]+)\s*([A-Za-z]+)\s*\//.exec(text);
  const factor = found?.[2] === undefined ? undefined : UNITS[found[2]];
  if (found?.[1] === undefined || factor === undefined) return undefined;
  return Number(found[1]) * factor;
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * Reads `docker stats` output (name, a tab, the memory column; terminal escapes included) and
 * keeps the highest use of every container whose name starts with `prefix`.
 */
export class MemorySamples {
  readonly highest = new Map<string, number>();
  private rest = '';

  constructor(private readonly prefix: string) {}

  push(chunk: string): void {
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop() ?? '';
    for (const raw of lines) {
      const [name, usage] = raw.replace(ESCAPES, '').trim().split('\t');
      if (name === undefined || usage === undefined || !name.startsWith(this.prefix)) continue;
      const value = parseMemUsage(usage);
      if (value === undefined) continue;
      this.highest.set(name, Math.max(this.highest.get(name) ?? 0, value));
    }
  }
}

/** Streams `docker stats` (one sample a second for every container) until `stop` is called. */
export function startMemorySampler(prefix: string): { samples: MemorySamples; stop(): void } {
  const samples = new MemorySamples(prefix);
  const child = spawn('docker', ['stats', '--format', '{{.Name}}\t{{.MemUsage}}'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (chunk: Buffer) => samples.push(chunk.toString('utf8')));
  child.on('error', () => undefined);
  return { samples, stop: () => child.kill('SIGTERM') };
}

/** The cgroup's highest memory use of a running container, in MiB, or `undefined`. */
export async function readMemoryPeak(
  containerId: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const result = await run(
    'docker',
    ['exec', containerId, 'cat', '/sys/fs/cgroup/memory.peak'],
    signal === undefined ? { timeoutMs: 10_000 } : { timeoutMs: 10_000, signal },
  );
  const bytes = Number(result.stdout.trim());
  return result.code === 0 && Number.isFinite(bytes) && bytes > 0 ? bytes / 1_048_576 : undefined;
}

export interface RequestLine {
  msg?: string;
  method?: string;
  route?: string | null;
  status?: number;
  durationMs?: number;
  time?: string;
}

/** The request lines (`msg: request`) among the log lines; other lines are ignored. */
export function requestLines(logs: string): RequestLine[] {
  const lines: RequestLine[] = [];
  for (const text of logs.split('\n')) {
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

/** The durations of the redirects (302, no route) logged between `from` and `to`, in ms. */
export function redirectDurations(
  lines: readonly RequestLine[],
  from: number,
  to: number,
): number[] {
  return lines
    .filter(
      (line) =>
        line.method === 'GET' &&
        line.status === 302 &&
        line.route === null &&
        typeof line.time === 'string' &&
        Date.parse(line.time) >= from &&
        Date.parse(line.time) <= to,
    )
    .map((line) => line.durationMs ?? Number.POSITIVE_INFINITY)
    .sort((a, b) => a - b);
}

/** The setup token of the last `setup.token` line in the logs. */
export function setupTokenOf(logs: string): string | undefined {
  let token: string | undefined;
  for (const line of logs.split('\n')) {
    if (!line.includes('setup.token')) continue;
    try {
      const entry = JSON.parse(line) as { event?: string; token?: string };
      if (entry.event === 'setup.token' && typeof entry.token === 'string') token = entry.token;
    } catch {
      // Not a JSON line.
    }
  }
  return token;
}

/** Waits `ms`, or less when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * What the check does on SIGINT and SIGTERM. The first signal aborts the check, which then removes
 * its stack. While the stack is being removed, every further signal is ignored, so that the
 * removal is never cut short. Only a second SIGINT before the removal has begun exits at once
 * (130); the next run removes what is left at its start.
 */
export function interruptHandler(hooks: {
  abort: () => void;
  cleaningUp: () => boolean;
  exit: (code: number) => void;
  log: (message: string) => void;
}): (signal: NodeJS.Signals) => void {
  let interrupted = false;
  return (signal) => {
    if (hooks.cleaningUp()) {
      hooks.log('release check: still removing the stack, please wait');
      return;
    }
    if (interrupted) {
      if (signal === 'SIGINT') hooks.exit(130);
      return;
    }
    interrupted = true;
    hooks.log('release check: interrupted, removing the stack');
    hooks.abort();
  };
}
