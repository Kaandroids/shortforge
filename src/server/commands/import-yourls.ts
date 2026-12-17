import { t } from '../../shared/strings.js';
import { runImportCommand, type ImportDeps, type ImportIo } from '../importer/index.js';
import { prepareCommand, type CommandContext } from '../operations/index.js';
import type { CommandContextOptions } from './context.js';

/** The parts of `process` the import uses for its signals. */
export interface SignalProcess {
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  off(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  exit(code: number): unknown;
}

export interface ImportCommandIo extends Omit<CommandContextOptions, 'signal' | 'prepare'> {
  stdout: ImportIo['stdout'];
  stderr: ImportIo['stderr'];
  signals: SignalProcess;
  /** Binds links and statistics over the prepared context (`createImportDeps` of compose.ts). */
  createDeps: (context: CommandContext) => ImportDeps;
  /** Test seam. Default `prepareCommand`. */
  prepare?: typeof prepareCommand;
  /** Test seam. Default `runImportCommand`. */
  run?: typeof runImportCommand;
}

/**
 * `shortforge import-yourls ARGS`: everything after the name goes to the importer unchanged, with
 * the output streams and the environment. The first SIGINT or SIGTERM aborts the import, which
 * rolls its open batch back; a second one exits at once with 130.
 */
export async function runImportYourls(
  args: readonly string[],
  io: ImportCommandIo,
): Promise<number> {
  const controller = new AbortController();
  const onSignal = (): void => {
    if (controller.signal.aborted) {
      io.signals.exit(130);
      return;
    }
    controller.abort();
    io.stderr.write(`${t('commands.stopping')}\n`);
  };
  io.signals.on('SIGINT', onSignal);
  io.signals.on('SIGTERM', onSignal);
  const run = io.run ?? runImportCommand;
  // Not `withCommandContext`: the importer decides when to prepare (after its arguments are
  // checked, so a usage error connects to nothing), and the pool must outlive that call, so this
  // function closes it itself once the importer has returned.
  const prepare = io.prepare ?? prepareCommand;
  let context: CommandContext | null = null;
  try {
    return await run(
      args,
      { stdout: io.stdout, stderr: io.stderr, env: io.env, signal: controller.signal },
      async () => {
        context = await prepare({
          env: io.env,
          ...(io.logStream === undefined ? {} : { logStream: io.logStream }),
          signal: controller.signal,
        });
        if (context === null) return null;
        return io.createDeps(context);
      },
    );
  } finally {
    await (context as CommandContext | null)?.database.close().catch(() => undefined);
    io.signals.off('SIGINT', onSignal);
    io.signals.off('SIGTERM', onSignal);
  }
}
