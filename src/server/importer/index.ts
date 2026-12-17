// Public exports of the importer module. Other modules import only this file.
import type { Links } from '../links/index.js';
import type { Config, Db, Logger } from '../operations/index.js';
import type { Stats } from '../stats/index.js';
import type { SourceOptions, YourlsSource } from './source.js';

export { parseImportArgs } from './args.js';
export { printable, safeCode } from './mapping.js';
export { runImportCommand } from './run.js';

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
  links: Pick<Links, 'createLink'>;
  stats: Pick<Stats, 'deriveClickFields' | 'recordClick' | 'recordHistoricalDays'>;
  log: Logger;
  /** Test seam. Default () => new Date(). */
  now?: () => Date;
  /** Test seam. Default openYourlsSource (source.ts). */
  openSource?: (options: SourceOptions) => Promise<YourlsSource>;
  /** Test seam: called after each batch with the batch number. */
  afterBatch?: (batch: number) => Promise<void>;
}
