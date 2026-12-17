import { describe, expect, it, vi } from 'vitest';
import { installCrashHandlers, type CrashProcess } from './crash.js';

type Listener = (reason: unknown) => void;

function fakeProcess() {
  const listeners = new Map<string, Listener>();
  const written: string[] = [];
  const exit = vi.fn();
  const proc: CrashProcess = {
    on(event, listener) {
      listeners.set(event, listener);
      return this;
    },
    stderr: { write: (text) => written.push(text) },
    exit,
  };
  return { proc, listeners, written, exit };
}

const connectError = () =>
  Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), {
    code: 'ECONNREFUSED',
    address: '10.0.0.5',
    port: 3306,
    syscall: 'connect',
  });

describe('installCrashHandlers', () => {
  it('registers a handler for an uncaught exception and for an unhandled rejection', () => {
    const f = fakeProcess();
    installCrashHandlers(f.proc);
    expect([...f.listeners.keys()].sort()).toEqual(['uncaughtException', 'unhandledRejection']);
  });

  it.each(['uncaughtException', 'unhandledRejection'])(
    'before a logger exists, writes one serialized JSON line for %s and exits 1',
    async (event) => {
      vi.resetModules();
      const { installCrashHandlers: install } = await import('./crash.js');
      const f = fakeProcess();
      install(f.proc);
      f.listeners.get(event)?.(connectError());
      expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
      expect(f.written).toHaveLength(1);
      const line = JSON.parse(f.written[0] ?? '') as Record<string, unknown>;
      expect(line).toMatchObject({ level: 60, msg: 'process crashed' });
      expect(line['err']).toMatchObject({ type: 'Error', code: 'ECONNREFUSED' });
      expect(f.written[0]).not.toContain('10.0.0.5');
    },
  );

  it('writes through the current logger as process.crashed once one is set', async () => {
    vi.resetModules();
    const { installCrashHandlers: install } = await import('./crash.js');
    const { createLogger, setLogger } = await import('./logger.js');
    const lines: Record<string, unknown>[] = [];
    setLogger(
      createLogger('info', {
        write: (chunk: string) => {
          lines.push(JSON.parse(chunk) as Record<string, unknown>);
        },
      }),
    );
    const f = fakeProcess();
    install(f.proc);
    f.listeners.get('unhandledRejection')?.(connectError());
    expect(f.written).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 60, msg: 'process.crashed' });
    expect(JSON.stringify(lines[0])).not.toContain('10.0.0.5');
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('handles a reason that is not an error, and a second crash only once', async () => {
    vi.resetModules();
    const { installCrashHandlers: install } = await import('./crash.js');
    const f = fakeProcess();
    install(f.proc);
    f.listeners.get('unhandledRejection')?.('a plain string with 10.0.0.5');
    f.listeners.get('uncaughtException')?.(new Error('again'));
    expect(f.exit).toHaveBeenCalledOnce();
    expect(f.written).toHaveLength(1);
    expect(f.written[0]).not.toContain('10.0.0.5');
  });
});
