import { describe, expect, it, vi } from 'vitest';
import {
  composeArgs,
  interruptHandler,
  MemorySamples,
  newSecrets,
  parseContainerState,
  parseMemUsage,
  redirectDurations,
  requestLines,
  run,
  setupTokenOf,
  stackEnvironment,
} from './stack.js';

describe('parseMemUsage', () => {
  it('reads the used part of the docker stats column in MiB', () => {
    expect(parseMemUsage('123.5MiB / 512MiB')).toBe(123.5);
    expect(parseMemUsage('1.5GiB / 7.748GiB')).toBe(1536);
    expect(parseMemUsage('512KiB / 128MiB')).toBe(0.5);
    expect(parseMemUsage('0B / 0B')).toBe(0);
    expect(parseMemUsage('--')).toBeUndefined();
  });
});

describe('MemorySamples', () => {
  it('keeps the highest sample of each container of the project, across split chunks and escapes', () => {
    const samples = new MemorySamples('sf-release');
    samples.push(
      '\u001b[Hsf-release-shortforge-1\t100MiB / 512MiB\u001b[K\nother-db\t900MiB / 7GiB\n',
    );
    samples.push('sf-release-db-1\t20');
    samples.push('0MiB / 512MiB\n\u001b[J\u001b[Hsf-release-shortforge-1\t150.5MiB / 512MiB\n');
    samples.push('sf-release-shortforge-1\t120MiB / 512MiB\n');
    expect(Object.fromEntries(samples.highest)).toEqual({
      'sf-release-shortforge-1': 150.5,
      'sf-release-db-1': 200,
    });
  });
});

describe('the request lines', () => {
  const at = (iso: string) => Date.parse(iso);
  const logs = [
    '{"level":30,"msg":"request","method":"GET","route":null,"status":302,"durationMs":2.5,"time":"2026-12-24T10:00:01.000Z"}',
    '{"level":30,"msg":"request","method":"GET","route":null,"status":302,"durationMs":1.5,"time":"2026-12-24T10:00:02.000Z"}',
    // Outside the window, another status, a route and a HEAD request are left out.
    '{"level":30,"msg":"request","method":"GET","route":null,"status":302,"durationMs":9,"time":"2026-12-24T09:59:59.000Z"}',
    '{"level":30,"msg":"request","method":"GET","route":null,"status":404,"durationMs":9,"time":"2026-12-24T10:00:01.000Z"}',
    '{"level":30,"msg":"request","method":"GET","route":"/api/v1/links","status":200,"durationMs":9,"time":"2026-12-24T10:00:01.000Z"}',
    '{"level":30,"msg":"request","method":"HEAD","route":null,"status":302,"durationMs":9,"time":"2026-12-24T10:00:01.000Z"}',
    '{"level":30,"msg":"click.dropped","time":"2026-12-24T10:00:01.000Z"}',
    'not json',
    '',
  ].join('\n');

  it('give the sorted durations of the redirects in the window', () => {
    const lines = requestLines(logs);
    expect(lines).toHaveLength(6);
    expect(
      redirectDurations(lines, at('2026-12-24T10:00:00Z'), at('2026-12-24T10:00:05Z')),
    ).toEqual([1.5, 2.5]);
  });
});

describe('setupTokenOf', () => {
  it('takes the token of the last setup.token line', () => {
    const logs = [
      '{"event":"setup.token","token":"first"}',
      'noise setup.token',
      '{"event":"setup.token","token":"second"}',
      '{"msg":"listening"}',
    ].join('\n');
    expect(setupTokenOf(logs)).toBe('second');
    expect(setupTokenOf('{"msg":"listening"}')).toBeUndefined();
  });
});

describe('parseContainerState', () => {
  it('reads the image, the OOM flag, the restart count and the exit code', () => {
    expect(parseContainerState('sha256:abc false 0 0\n')).toEqual({
      imageId: 'sha256:abc',
      oomKilled: false,
      restartCount: 0,
      exitCode: 0,
    });
    expect(parseContainerState('sha256:abc true 2 137')).toEqual({
      imageId: 'sha256:abc',
      oomKilled: true,
      restartCount: 2,
      exitCode: 137,
    });
    expect(parseContainerState('')).toBeUndefined();
  });
});

describe('the stack environment', () => {
  it("replaces every variable Compose reads, so that the caller's shell changes nothing", () => {
    const secrets = newSecrets();
    const env = stackEnvironment('1.2.3', secrets, {
      PATH: '/bin',
      HOME: '/home/x',
      CLICK_RETENTION_DAYS: '7',
      PUBLIC_URL: 'https://elsewhere.example',
      YOURLS_MYSQL_PASSWORD: 'leftover',
      LOG_LEVEL: 'debug',
    });
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/x',
      PUBLIC_URL: 'http://localhost',
      SHORTFORGE_DOMAIN: 'http://localhost',
      SHORTFORGE_VERSION: '1.2.3',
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
    });
  });

  it('makes random hexadecimal passwords of 64 characters, new for each run', () => {
    const one = newSecrets();
    const two = newSecrets();
    for (const value of Object.values(one)) expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(one.postgresPassword).not.toBe(two.postgresPassword);
  });

  it('runs Compose with the shipped files, the release-check overlay and no .env of the checkout', () => {
    const args = composeArgs(['up', '-d']);
    expect(args.slice(0, 3)).toEqual(['compose', '-p', 'sf-release']);
    expect(args).toContain('--project-directory');
    expect(args.join(' ')).toContain('--env-file /dev/null');
    expect(args.join(' ')).toContain(
      '-f compose.yaml -f compose.caddy.yaml -f compose.release-check.yaml up -d',
    );
  });
});

describe('interruptHandler', () => {
  function handler(cleaning: { now: boolean }) {
    const hooks = {
      abort: vi.fn(),
      exit: vi.fn(),
      log: vi.fn(),
      cleaningUp: () => cleaning.now,
    };
    return { hooks, onSignal: interruptHandler(hooks) };
  }

  it('aborts the check on the first signal and exits at once on a second SIGINT', () => {
    const { hooks, onSignal } = handler({ now: false });
    onSignal('SIGINT');
    expect(hooks.abort).toHaveBeenCalledTimes(1);
    expect(hooks.exit).not.toHaveBeenCalled();
    onSignal('SIGINT');
    expect(hooks.exit).toHaveBeenCalledWith(130);
    expect(hooks.abort).toHaveBeenCalledTimes(1);
  });

  it('does not exit on a second SIGTERM', () => {
    const { hooks, onSignal } = handler({ now: false });
    onSignal('SIGTERM');
    onSignal('SIGTERM');
    expect(hooks.abort).toHaveBeenCalledTimes(1);
    expect(hooks.exit).not.toHaveBeenCalled();
  });

  it('ignores every signal while the stack is being removed', () => {
    const cleaning = { now: false };
    const { hooks, onSignal } = handler(cleaning);
    onSignal('SIGINT');
    cleaning.now = true;
    onSignal('SIGINT');
    onSignal('SIGTERM');
    onSignal('SIGINT');
    expect(hooks.exit).not.toHaveBeenCalled();
    expect(hooks.abort).toHaveBeenCalledTimes(1);
    expect(hooks.log).toHaveBeenLastCalledWith(
      'release check: still removing the stack, please wait',
    );
  });

  it('ignores a first signal that comes during the removal too', () => {
    const { hooks, onSignal } = handler({ now: true });
    onSignal('SIGINT');
    expect(hooks.abort).not.toHaveBeenCalled();
    expect(hooks.exit).not.toHaveBeenCalled();
  });
});

describe('run', () => {
  const groupOf = async (detached: boolean): Promise<string> =>
    (await run('sh', ['-c', 'ps -o pgid= -p $$'], { timeoutMs: 10_000, detached })).stdout.trim();

  it('starts a detached command in its own process group, out of reach of a Ctrl-C', async () => {
    const own = await groupOf(false);
    const detached = await groupOf(true);
    expect(own).toMatch(/^\d+$/);
    expect(detached).toMatch(/^\d+$/);
    expect(detached).not.toBe(own);
  });
});
