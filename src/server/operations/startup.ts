import { constants } from 'node:os';
import type { FastifyInstance } from 'fastify';
import { t } from '../../shared/strings.js';
import { initConfig, type Config } from './config.js';
import { connectWithRetry, createDatabase, setDb, type Database, type Db } from './database.js';
import { StartupAborted, StartupError } from './errors.js';
import { createScheduler, type ScheduledTask, type Scheduler } from './scheduler.js';
import { createLogger, setLogger, type Logger } from './logger.js';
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
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Resolves with the process exit code once the server has stopped or startup has failed. */
export async function serve(options: ServeOptions): Promise<number> {
  const controller = new AbortController();
  let signalName: NodeJS.Signals | undefined;
  let listenStarted = false;
  let config: Config | undefined;
  let logger: Logger | undefined;
  let database: Database | undefined;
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

  const steps: StartupSteps = {
    config: () => {
      const result = initConfig(process.env);
      if (!result.ok) {
        process.stderr.write(`${result.message}\n`);
        throw new StartupReported();
      }
      config = result.config;
      logger = createLogger(config.logLevel);
      setLogger(logger);
      const host = new URL(config.publicUrl);
      if (host.protocol === 'http:' && !localHosts.has(host.hostname)) {
        logger.warn(t('startup.httpPublicUrl'));
      }
      if (config.trustProxyIsDefault) logger.warn(t('startup.trustProxyDefault'));
      return Promise.resolve();
    },
    database: async (stepSignal) => {
      if (config === undefined) throw new Error('startup steps ran out of order');
      database = createDatabase(config.databaseUrl);
      setDb(database.db);
      await connectWithRetry(database, { signal: stepSignal });
      await runMigrations(database.pool, { signal: stepSignal });
    },
    settings: async () => {
      if (database === undefined) throw new Error('startup steps ran out of order');
      await validateAllSettings(database.db);
    },
    setupToken: async () => {
      if (database === undefined || logger === undefined) {
        throw new Error('startup steps ran out of order');
      }
      await prepareSetupToken({ db: database.db, hasUsers: options.hasUsers, logger });
    },
    listen: async () => {
      if (config === undefined || logger === undefined || database === undefined) {
        throw new Error('startup steps ran out of order');
      }
      listenStarted = true;
      app = await options.createApp({ config, logger, database, version: readVersion() });
      await app.listen({ port: options.port ?? 3000, host: '0.0.0.0' });
    },
    scheduler: () => {
      if (config === undefined || logger === undefined || database === undefined) {
        throw new Error('startup steps ran out of order');
      }
      const created = createScheduler({ log: logger });
      for (const task of options.tasks?.({ config, database, logger }) ?? []) {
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
        if (err instanceof StartupError && logger) {
          // The message is written for the operator and holds no value.
          logger.fatal(err.message);
        } else if (!(err instanceof StartupReported)) {
          const code = err instanceof Error && 'code' in err ? err.code : undefined;
          const fields = { errorClass: err instanceof Error ? err.name : 'unknown', code };
          if (logger) logger.fatal(fields, t('startup.failed'));
          else process.stderr.write(`${t('startup.failed')}\n`);
        }
        // The scheduler step is last, so no scheduler is running when a step fails.
        await app?.close().catch(() => undefined);
        await database?.close().catch(() => undefined);
        return 1;
      }
    }

    if (signalName === undefined) {
      await new Promise<void>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }

    if (!listenStarted || app === undefined) {
      logger?.info(t('startup.stoppedBySignal'));
      await database?.close().catch(() => undefined);
      return 128 + constants.signals[signalName ?? 'SIGTERM'];
    }

    logger?.info(t('startup.shuttingDown'));
    try {
      // The scheduler stops alongside the server; the pool closes after both.
      const [closed] = await Promise.allSettled([app.close(), scheduler?.stop(2000)]);
      if (closed.status === 'rejected') throw closed.reason;
      await database?.close();
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined;
      logger?.fatal(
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
