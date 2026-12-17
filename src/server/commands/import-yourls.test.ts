import { describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '../operations/index.js';
import type { runImportCommand } from '../importer/index.js';
import { runImportYourls, type SignalProcess } from './import-yourls.js';
import type { ImportIo } from '../importer/index.js';

function signals() {
  const handlers = new Map<string, () => void>();
  const exit = vi.fn();
  const proc: SignalProcess = {
    on: (event, listener) => void handlers.set(event, listener),
    off: (event, listener) => {
      if (handlers.get(event) === listener) handlers.delete(event);
    },
    exit,
  };
  return { proc, handlers, exit };
}

function setup() {
  const out: string[] = [];
  const err: string[] = [];
  const close = vi.fn(() => Promise.resolve());
  const context = {
    config: { logLevel: 'info' },
    logger: {},
    database: { db: { marker: 'db' }, close },
    applied: [],
    version: '0.0.0',
  } as unknown as CommandContext;
  const s = signals();
  return {
    out,
    err,
    close,
    context,
    s,
    io: {
      env: { YOURLS_MYSQL_URL: 'mysql://reader@db.test/yourls' },
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: (text: string) => err.push(text) },
      signals: s.proc,
    },
  };
}

describe('runImportYourls', () => {
  it('hands every argument unchanged, and the io, to the importer and returns its code', async () => {
    const x = setup();
    const run = vi.fn<typeof runImportCommand>(() => Promise.resolve(2));
    const args = ['--owner', 'alice', '--prefix=', '--dry-run', '', '--help'];
    expect(await runImportYourls(args, { ...x.io, run })).toBe(2);
    expect(run).toHaveBeenCalledOnce();
    const [receivedArgs, receivedIo] = run.mock.calls[0] ?? [];
    expect(receivedArgs).toEqual(args);
    expect(receivedIo?.stdout).toBe(x.io.stdout);
    expect(receivedIo?.stderr).toBe(x.io.stderr);
    expect(receivedIo?.env).toBe(x.io.env);
    expect(receivedIo?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([0, 1, 2] as const)('returns the exit code %i of the importer', async (code) => {
    const x = setup();
    expect(await runImportYourls([], { ...x.io, run: () => Promise.resolve(code) })).toBe(code);
  });

  it('prepares startup steps 1 to 3 only when the importer asks, and closes the pool after it', async () => {
    const x = setup();
    const prepare = vi.fn(() => Promise.resolve(x.context));
    let deps: unknown;
    const run = async (_a: readonly string[], _i: ImportIo, make: () => Promise<unknown>) => {
      expect(prepare).not.toHaveBeenCalled();
      deps = await make();
      expect(x.close).not.toHaveBeenCalled();
      return 0 as const;
    };
    await runImportYourls([], { ...x.io, run, prepare });
    expect(prepare).toHaveBeenCalledOnce();
    expect(deps).toMatchObject({ db: { marker: 'db' }, config: x.context.config });
    expect(x.close).toHaveBeenCalledOnce();
  });

  it('answers null for a failed preparation and has no pool to close', async () => {
    const x = setup();
    let deps: unknown = 'unset';
    const run = async (_a: readonly string[], _i: ImportIo, make: () => Promise<unknown>) => {
      deps = await make();
      return 1 as const;
    };
    expect(await runImportYourls([], { ...x.io, run, prepare: () => Promise.resolve(null) })).toBe(
      1,
    );
    expect(deps).toBeNull();
    expect(x.close).not.toHaveBeenCalled();
  });

  it('aborts on the first signal with a message, exits 130 on the second, and removes its handlers', async () => {
    const x = setup();
    let signal: AbortSignal | undefined;
    const run = (_a: readonly string[], io: ImportIo) => {
      signal = io.signal;
      x.s.handlers.get('SIGINT')?.();
      expect(signal?.aborted).toBe(true);
      expect(x.err).toEqual(['Stopping: rolling back the open batch.\n']);
      expect(x.s.exit).not.toHaveBeenCalled();
      x.s.handlers.get('SIGTERM')?.();
      expect(x.s.exit).toHaveBeenCalledExactlyOnceWith(130);
      return Promise.resolve(1 as const);
    };
    await runImportYourls([], { ...x.io, run });
    expect(x.s.handlers.size).toBe(0);
  });

  it('with the placeholder importer, exits 2 and says so on stderr', async () => {
    const x = setup();
    expect(await runImportYourls([], x.io)).toBe(2);
    expect(x.err.join('')).toContain('import-yourls');
    expect(x.s.handlers.size).toBe(0);
  });
});
