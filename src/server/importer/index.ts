// Public exports of the importer module. Other modules import only this file.
import type { Config, Db, Logger } from '../operations/index.js';
import { t } from '../../shared/strings.js';

export { printable, safeCode } from './mapping.js';

export type ImportExitCode = 0 | 1 | 2;

export interface ImportIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
  env: Readonly<Record<string, string | undefined>>;
  /** Aborted by the first SIGINT or SIGTERM: the open batch is rolled back. */
  signal?: AbortSignal;
}

export interface ImportDeps {
  db: Db;
  config: Config;
  log: Logger;
}

/**
 * The command entry. The arguments, the reader and the import itself come with the later issues
 * of the importer; until then every call is a usage error that names the missing feature.
 */
export function runImportCommand(
  argv: readonly string[],
  io: ImportIo,
  prepare: () => Promise<ImportDeps | null>,
): Promise<ImportExitCode> {
  void argv;
  void prepare;
  io.stderr.write(`${t('commands.importUnavailable')}\n`);
  return Promise.resolve(2);
}
