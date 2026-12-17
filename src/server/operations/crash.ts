import { t } from '../../shared/strings.js';
import { getLogger, serializeErr } from './logger.js';

/** The parts of `process` the crash handlers use. */
export interface CrashProcess {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (reason: unknown) => void): this;
  stderr: { write(text: string): unknown };
  exit(code: number): unknown;
}

/**
 * Registers handlers for an uncaught exception and an unhandled rejection that write one `fatal`
 * line through the error serializer, then exit with 1. Before the first startup step has made a
 * logger, the same line is written to standard error by hand.
 */
export function installCrashHandlers(proc: CrashProcess): void {
  let crashing = false;
  const crashed = (reason: unknown): void => {
    if (crashing) return;
    crashing = true;
    try {
      try {
        getLogger().fatal({ err: reason }, t('process.crashed'));
      } catch {
        proc.stderr.write(
          `${JSON.stringify({ level: 60, msg: t('process.crashedPlain'), err: serializeErr(reason) })}\n`,
        );
      }
    } finally {
      proc.exit(1);
    }
  };
  proc.on('uncaughtException', crashed);
  proc.on('unhandledRejection', crashed);
}
