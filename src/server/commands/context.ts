import type pino from 'pino';
import { prepareCommand, type CommandContext } from '../operations/index.js';

export interface CommandContextOptions {
  env: NodeJS.ProcessEnv;
  /** Where log lines go; standard error when absent. */
  logStream?: pino.DestinationStream;
  signal?: AbortSignal;
  /** Test seam. Default `prepareCommand`. */
  prepare?: typeof prepareCommand;
}

/**
 * Runs startup steps 1 to 3, then `run`, and closes the pool afterwards. A failed preparation has
 * reported itself and gives exit code 1. No signal handler is installed: a SIGINT during a
 * migration ends the process and PostgreSQL rolls the open transaction back.
 */
export async function withCommandContext(
  options: CommandContextOptions,
  run: (context: CommandContext) => Promise<number>,
): Promise<number> {
  const prepare = options.prepare ?? prepareCommand;
  const context = await prepare({
    env: options.env,
    ...(options.logStream === undefined ? {} : { logStream: options.logStream }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (context === null) return 1;
  try {
    return await run(context);
  } finally {
    await context.database.close().catch(() => undefined);
  }
}
