import { constants } from 'node:os';
import pino from 'pino';
import type { FastifyInstance } from 'fastify';
import { t } from '../../shared/strings.js';
import { initConfig, type Config } from './config.js';
import { connectWithRetry, createDatabase, setDb, type Database, type Db } from './database.js';
import { StartupAborted, StartupError } from './errors.js';
import { createScheduler, type ScheduledTask, type Scheduler } from './scheduler.js';
import { createLogger, loggableCode, setLogger, type Logger } from './logger.js';
import { runMigrations } from './migrations.js';
import { validateAllSettings } from './settings.js';
import { prepareSetupToken } from './setup.js';
import { readVersion } from './version.js';

/** The startup steps in their fixed order. Later milestones fill in the placeholders. */
export const startupOrder = [
  'config',
  'database',
  'settings',
  'setupToken',
  'listen',
  'scheduler',
] as const;
export type StartupStepName = (typeof startupOrder)[number];
export type StartupSteps = Record<StartupStepName, (signal: AbortSignal) => Promise<void>>;

export { StartupAborted };

/** Thrown when a step has already told the operator what is wrong. */
class StartupReported extends Error {}

/** Runs each step once, in `startupOrder`; stops before the next step once `signal` is aborted. */
export async function runStartup(steps: StartupSteps, signal: AbortSignal): Promise<void> {
  for (const name of startupOrder) {
    if (signal.aborted) throw new StartupAborted();
    await steps[name](signal);
  }
}

/** What the first three startup steps leave behind. */
interface CoreState {
  config?: Config;
  logger?: Logger;
  database?: Database;
  /** The migrations step 2 applied, in order. */
  applied?: string[];
}

interface CoreOptions {
  env: NodeJS.ProcessEnv;
  state: CoreState;
  /** `serve` only: the warnings about `PUBLIC_URL` and `TRUST_PROXY` concern the HTTP server. */
  warnAboutHttp: boolean;
  /** Where the configuration message goes. */
  stderr: { write(text: string): unknown };
  /** Where the logger writes; standard output when absent. */
  logStream?: pino.DestinationStream;
}

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The first three steps, shared by `serve` and the operator commands. */
function createCoreSteps(options: CoreOptions): Pick<StartupSteps, (typeof COMMAND_STEPS)[number]> {
  const { state } = options;
  return {
    config: () => {
      const result = initConfig(options.env);
      if (!result.ok) {
        options.stderr.write(`${result.message}\n`);
        throw new StartupReported();
      }
      state.config = result.config;
      state.logger = createLogger(result.config.logLevel, options.logStream);
      setLogger(state.logger);
      if (options.warnAboutHttp) {
        const host = new URL(result.config.publicUrl);
        if (host.protocol === 'http:' && !localHosts.has(host.hostname)) {
          state.logger.warn(t('startup.httpPublicUrl'));
        }
        if (result.config.trustProxyIsDefault) state.logger.warn(t('startup.trustProxyDefault'));
      }
      return Promise.resolve();
    },
    database: async (stepSignal) => {
      if (state.config === undefined) throw new Error('startup steps ran out of order');
      state.database = createDatabase(state.config.databaseUrl);
      setDb(state.database.db);
      await connectWithRetry(state.database, { signal: stepSignal });
      state.applied = (await runMigrations(state.database.pool, { signal: stepSignal })).applied;
    },
    settings: async () => {
      if (state.database === undefined) throw new Error('startup steps ran out of order');
      await validateAllSettings(state.database.db);
    },
  };
}

/** Tells the operator why a step failed, once and without any value. */
function reportStartupFailure(
  err: unknown,
  state: CoreState,
  stderr: { write(text: string): unknown },
): void {
  if (err instanceof StartupError && state.logger) {
    // The message is written for the operator and holds no value.
    state.logger.fatal(err.message);
  } else if (!(err instanceof StartupReported)) {
    const raw = err instanceof Error && 'code' in err ? err.code : undefined;
    const code = typeof raw === 'string' && loggableCode.test(raw) ? raw : undefined;
    const fields = { errorClass: err instanceof Error ? err.name : 'unknown', code };
    if (state.logger) state.logger.fatal(fields, t('startup.failed'));
    else stderr.write(`${t('startup.failed')}\n`);
  }
}

/** The steps an operator command runs; it never runs the setup token, listener or scheduler. */
export const COMMAND_STEPS = ['config', 'database', 'settings'] as const;

export interface CommandContext {
  config: Config;
  /** JSON lines on stderr. */
  logger: Logger;
  database: Database;
  /** The tags `runMigrations` applied in step 2, in order. */
  applied: string[];
  version: string;
}

/**
 * Steps 1 to 3 of the startup sequence for an operator command, logging to stderr so that stdout
 * keeps the command's result. A failure is reported on the log stream and answers null.
 */
export async function prepareCommand(options: {
  env: NodeJS.ProcessEnv;
  /** Where the logger writes. Default standard error. */
  logStream?: pino.DestinationStream;
  signal?: AbortSignal;
}): Promise<CommandContext | null> {
  const state: CoreState = {};
  const logStream = options.logStream ?? pino.destination(2);
  const steps = createCoreSteps({
    env: options.env,
    state,
    warnAboutHttp: false,
    stderr: { write: (text) => logStream.write(text) },
    logStream,
  });
  const signal = options.signal ?? new AbortController().signal;
  try {
    for (const name of COMMAND_STEPS) {
      if (signal.aborted) throw new StartupAborted();
      await steps[name](signal);
    }
  } catch (err) {
    if (!(err instanceof StartupAborted)) {
      reportStartupFailure(err, state, { write: (text) => logStream.write(text) });
    }
    await state.database?.close().catch(() => undefined);
    return null;
  }
  if (state.config === undefined || state.logger === undefined || state.database === undefined) {
    throw new Error('startup steps ran out of order');
  }
  return {
    config: state.config,
    logger: state.logger,
    database: state.database,
    applied: state.applied ?? [],
    version: readVersion(),
  };
}

export interface ServeOptions {
  /** Accounts' `hasUsers`, passed in because operations does not import accounts. */
  hasUsers: (db: Db) => Promise<boolean>;
  /** Default 3000, which the Compose files and the image health check rely on. */
  port?: number;
  createApp(deps: {
    config: Config;
    logger: Logger;
    database: Database;
    version: string;
  }): Promise<FastifyInstance>;
  /** The periodic tasks of the scheduler step, which only `serve` runs. */
  tasks?: (deps: { config: Config; database: Database; logger: Logger }) => ScheduledTask[];
}

const shutdownTimeoutMs = 8000;
/** Resolves with the process exit code once the server has stopped or startup has failed. */
export async function serve(options: ServeOptions): Promise<number> {
  const controller = new AbortController();
  let signalName: NodeJS.Signals | undefined;
  let listenStarted = false;
  const state: CoreState = {};
  let app: FastifyInstance | undefined;
  let scheduler: Scheduler | undefined;

  // The handlers come first: a signal during startup must stop it.
  const onSignal = (name: NodeJS.Signals): void => {
    if (signalName !== undefined) return;
    signalName = name;
    controller.abort();
    const code = listenStarted ? 1 : 128 + constants.signals[name];
    setTimeout(() => process.exit(code), shutdownTimeoutMs).unref();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  const core = createCoreSteps({
    env: process.env,
    state,
    warnAboutHttp: true,
    stderr: process.stderr,
  });
  const steps: StartupSteps = {
    ...core,
    setupToken: async () => {
      if (state.database === undefined || state.logger === undefined) {
        throw new Error('startup steps ran out of order');
      }
      await prepareSetupToken({
        db: state.database.db,
        hasUsers: options.hasUsers,
        logger: state.logger,
      });
    },
    listen: async () => {
      if (
        state.config === undefined ||
        state.logger === undefined ||
        state.database === undefined
      ) {
        throw new Error('startup steps ran out of order');
      }
      listenStarted = true;
      app = await options.createApp({
        config: state.config,
        logger: state.logger,
        database: state.database,
        version: readVersion(),
      });
      await app.listen({ port: options.port ?? 3000, host: '0.0.0.0' });
    },
    scheduler: () => {
      if (
        state.config === undefined ||
        state.logger === undefined ||
        state.database === undefined
      ) {
        throw new Error('startup steps ran out of order');
      }
      const created = createScheduler({ log: state.logger });
      for (const task of options.tasks?.({
        config: state.config,
        database: state.database,
        logger: state.logger,
      }) ?? []) {
        created.registerTask(task.name, task.everyMs, task.firstDelayMs, task.run);
      }
      created.start();
      scheduler = created;
      return Promise.resolve();
    },
  };

  try {
    try {
      await runStartup(steps, controller.signal);
    } catch (err) {
      if (!(err instanceof StartupAborted)) {
        reportStartupFailure(err, state, process.stderr);
        // The scheduler step is last, so no scheduler is running when a step fails.
        await app?.close().catch(() => undefined);
        await state.database?.close().catch(() => undefined);
        return 1;
      }
    }

    if (signalName === undefined) {
      await new Promise<void>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }

    if (!listenStarted || app === undefined) {
      state.logger?.info(t('startup.stoppedBySignal'));
      await state.database?.close().catch(() => undefined);
      return 128 + constants.signals[signalName ?? 'SIGTERM'];
    }

    state.logger?.info(t('startup.shuttingDown'));
    try {
      // The scheduler stops alongside the server; the pool closes after both.
      const [closed] = await Promise.allSettled([app.close(), scheduler?.stop(2000)]);
      if (closed.status === 'rejected') throw closed.reason;
      await state.database?.close();
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined;
      state.logger?.fatal(
        { errorClass: err instanceof Error ? err.name : 'unknown', code },
        t('startup.shutdownFailed'),
      );
      return 1;
    }
    return 0;
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }
}
