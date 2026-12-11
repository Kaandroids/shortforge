// Imported first by cli.ts and itself free of dependencies, so that the check runs before any
// package is loaded.
import { t } from '../shared/strings.js';

/** The message to print when the Node.js version is not major 22, or undefined when it is. */
export function nodeVersionProblem(version: string): string | undefined {
  return version.startsWith('22.') ? undefined : t('startup.nodeVersion', { version });
}

/** The parts of `process` that `prepareProcess` uses. */
export interface ProcessLike {
  versions: { node?: string | undefined };
  env: Record<string, string | undefined>;
  stderr: { write(text: string): unknown };
  exit(code: number): unknown;
}

/** Start-of-process work: stops on an unsupported Node.js version, then fixes the time zone. */
export function prepareProcess(proc: ProcessLike): void {
  const problem = nodeVersionProblem(proc.versions.node ?? '');
  if (problem !== undefined) {
    proc.stderr.write(`${problem}\n`);
    proc.exit(1);
    return;
  }
  proc.env['TZ'] = 'UTC';
}
