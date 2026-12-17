import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { runStartup, serve, startupOrder, StartupAborted, type StartupSteps } from './startup.js';

// The shutdown test needs no database: the steps that would reach one are replaced.
const poolEvents = vi.hoisted(() => [] as string[]);

vi.mock('./database.js', () => ({
  createDatabase: () => ({
    pool: {},
    db: {},
    check: () => Promise.resolve(),
    close: () => {
      poolEvents.push('pool.close');
      return Promise.resolve();
    },
  }),
  setDb: () => undefined,
  connectWithRetry: () => Promise.resolve(),
}));
vi.mock('./migrations.js', () => ({ runMigrations: () => Promise.resolve({ applied: [] }) }));
vi.mock('./setup.js', () => ({ prepareSetupToken: () => Promise.resolve() }));
vi.mock('./settings.js', () => ({ validateAllSettings: () => Promise.resolve() }));

function fakeSteps(calls: string[], onStep?: (name: string) => void): StartupSteps {
  return Object.fromEntries(
    startupOrder.map((name) => [
      name,
      (): Promise<void> => {
        calls.push(name);
        onStep?.(name);
        return Promise.resolve();
      },
    ]),
  ) as unknown as StartupSteps;
}

describe('startup order', () => {
  it('is config, database, settings, setup token, listener, scheduler', () => {
    expect(startupOrder).toEqual([
      'config',
      'database',
      'settings',
      'setupToken',
      'listen',
      'scheduler',
    ]);
  });
});

describe('runStartup', () => {
  it('runs every step once, in the fixed order', async () => {
    const calls: string[] = [];
    await runStartup(fakeSteps(calls), new AbortController().signal);
    expect(calls).toEqual([...startupOrder]);
  });

  it('waits for a step to finish before the next one starts', async () => {
    const calls: string[] = [];
    const steps = fakeSteps(calls);
    steps.database = async () => {
      calls.push('database:start');
      await new Promise((resolve) => setTimeout(resolve, 10));
      calls.push('database:end');
    };
    await runStartup(steps, new AbortController().signal);
    expect(calls.slice(0, 4)).toEqual(['config', 'database:start', 'database:end', 'settings']);
  });

  it('stops before the next step once the signal is aborted', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const steps = fakeSteps(calls, (name) => {
      if (name === 'database') controller.abort();
    });
    await expect(runStartup(steps, controller.signal)).rejects.toBeInstanceOf(StartupAborted);
    expect(calls).toEqual(['config', 'database']);
  });

  it('runs no step when the signal is aborted already', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    controller.abort();
    await expect(runStartup(fakeSteps(calls), controller.signal)).rejects.toBeInstanceOf(
      StartupAborted,
    );
    expect(calls).toEqual([]);
  });

  it('gives each step the signal', async () => {
    const controller = new AbortController();
    const received = vi.fn();
    const steps = fakeSteps([]);
    steps.config = (signal) => {
      received(signal);
      return Promise.resolve();
    };
    await runStartup(steps, controller.signal);
    expect(received).toHaveBeenCalledWith(controller.signal);
  });

  it('does not run the later steps when one fails', async () => {
    const calls: string[] = [];
    const steps = fakeSteps(calls);
    steps.settings = () => Promise.reject(new Error('boom'));
    await expect(runStartup(steps, new AbortController().signal)).rejects.toThrow('boom');
    expect(calls).toEqual(['config', 'database']);
  });
});

describe('serve shutdown', () => {
  it('logs fatal with the error class and code only, and returns 1, when closing fails', async () => {
    vi.stubEnv('PUBLIC_URL', 'http://localhost:3000');
    vi.stubEnv('DATABASE_URL', 'postgres://db.internal/app');
    vi.stubEnv('LOG_LEVEL', 'fatal');
    const fatal = vi.fn();
    const failure = Object.assign(new Error('secret-detail-probe'), { code: 'EBUSY' });
    const exitCode = serve({
      port: 0,
      hasUsers: () => Promise.resolve(true),
      createApp: ({ logger }) => {
        logger.fatal = fatal as never;
        // Once listening has started, a signal begins the graceful shutdown.
        setImmediate(() => process.emit('SIGTERM'));
        return Promise.resolve({
          listen: () => Promise.resolve(),
          close: () => Promise.reject(failure),
        } as unknown as FastifyInstance);
      },
    });
    try {
      expect(await exitCode).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(fatal).toHaveBeenCalledWith({ errorClass: 'Error', code: 'EBUSY' }, 'shutdown failed');
  });

  it('starts the scheduler with the tasks, then on a signal stops it alongside app.close and closes the pool after both', async () => {
    vi.stubEnv('PUBLIC_URL', 'http://localhost:3000');
    vi.stubEnv('DATABASE_URL', 'postgres://db.internal/app');
    vi.stubEnv('LOG_LEVEL', 'fatal');
    const events: string[] = [];
    let releaseClose: () => void = () => undefined;
    const exitCode = serve({
      port: 0,
      hasUsers: () => Promise.resolve(true),
      tasks: () => [
        {
          name: 'probe',
          everyMs: 86_400_000,
          firstDelayMs: 0,
          run: (signal) =>
            new Promise<void>((resolve) => {
              events.push('task.started');
              signal.addEventListener('abort', () => {
                events.push('task.aborted');
                resolve();
              });
            }),
        },
      ],
      createApp: () => {
        setTimeout(() => process.emit('SIGTERM'), 30);
        return Promise.resolve({
          listen: () => Promise.resolve(),
          close: () => {
            events.push('app.close');
            return new Promise<void>((resolve) => {
              releaseClose = resolve;
            });
          },
        } as unknown as FastifyInstance);
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
      // The app is still closing, yet the scheduler has stopped its run and the pool is open.
      expect(events).toEqual(['task.started', 'app.close', 'task.aborted']);
      expect(poolEvents).toEqual([]);
      releaseClose();
      expect(await exitCode).toBe(0);
      expect(poolEvents).toEqual(['pool.close']);
    } finally {
      vi.unstubAllEnvs();
      poolEvents.length = 0;
    }
  });

  it('asks for the tasks once, after the listener', async () => {
    vi.stubEnv('PUBLIC_URL', 'http://localhost:3000');
    vi.stubEnv('DATABASE_URL', 'postgres://db.internal/app');
    vi.stubEnv('LOG_LEVEL', 'fatal');
    const events: string[] = [];
    const exitCode = serve({
      port: 0,
      hasUsers: () => Promise.resolve(true),
      tasks: () => {
        events.push('tasks');
        return [];
      },
      createApp: () => {
        events.push('createApp');
        setImmediate(() => process.emit('SIGTERM'));
        return Promise.resolve({
          listen: () => {
            events.push('listen');
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        } as unknown as FastifyInstance);
      },
    });
    try {
      expect(await exitCode).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(events).toEqual(['createApp', 'listen', 'tasks']);
  });
});
