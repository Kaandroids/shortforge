import { createLinks, type Links, type TitleFetcher } from '../links/index.js';
import { createStats, type CountryLookup, type Stats } from '../stats/index.js';
import type { Config, Db, Logger } from '../operations/index.js';
import type { ImportDeps, ImportExitCode, ImportIo } from '../importer/index.js';
import { runImportCommand } from '../importer/index.js';

/** Captured output of one run: stdout and stderr as text. */
export interface ImportRun {
  code: ImportExitCode;
  stdout: string;
  stderr: string;
}

export interface ImportDepsOptions {
  db: Db;
  config: Config;
  log: Logger;
  /** Test seam: replaces `random keyword` drawing of the links module. */
  randomKeyword?: (length: number) => string;
  /** Wraps `createLink`, for tests that force a failure or sample the database. */
  wrapLinks?: (links: Links) => Pick<Links, 'createLink'>;
  /** Replaces the title fetcher, which rejects by default, so that a test can see it called. */
  fetchTitle?: TitleFetcher;
  now?: () => Date;
  afterBatch?: ImportDeps['afterBatch'];
  /** Wraps or replaces the YOURLS source, for tests that force a source failure. */
  openSource?: ImportDeps['openSource'];
  /** The country lookup of stats; default the file in the image. */
  countries?: CountryLookup;
  /** Wraps the click functions of stats, for spies and forced failures. */
  wrapStats?: (stats: ImportDeps['stats']) => ImportDeps['stats'];
}

/**
 * The importer's dependencies for a test database. A title fetch is a failure: the importer must
 * make no outbound request.
 */
export function importDeps(options: ImportDepsOptions): ImportDeps {
  const links = createLinks({
    db: options.db,
    config: options.config,
    fetchTitle:
      options.fetchTitle ??
      (() => Promise.reject(new Error('the importer must not fetch a title'))),
    ownAddresses: () => Promise.resolve([]),
    ...(options.randomKeyword === undefined ? {} : { randomKeyword: options.randomKeyword }),
  });
  const stats: Pick<Stats, 'deriveClickFields' | 'recordClick' | 'recordHistoricalDays'> =
    createStats({
      db: options.db,
      config: options.config,
      log: options.log,
      ...(options.countries === undefined ? {} : { countries: options.countries }),
    });
  return {
    db: options.db,
    config: options.config,
    log: options.log,
    links: options.wrapLinks === undefined ? links : options.wrapLinks(links),
    stats: options.wrapStats === undefined ? stats : options.wrapStats(stats),
    now: options.now ?? (() => new Date('2026-12-17T12:00:00Z')),
    ...(options.afterBatch === undefined ? {} : { afterBatch: options.afterBatch }),
    ...(options.openSource === undefined ? {} : { openSource: options.openSource }),
  };
}

/** Runs the import command with captured output. */
export async function runImportForTest(
  argv: readonly string[],
  deps: ImportDeps,
  env: Record<string, string | undefined>,
  signal?: AbortSignal,
): Promise<ImportRun> {
  const out: string[] = [];
  const err: string[] = [];
  const io: ImportIo = {
    stdout: { write: (text) => out.push(text) },
    stderr: { write: (text) => err.push(text) },
    env,
    ...(signal === undefined ? {} : { signal }),
  };
  const code = await runImportCommand(argv, io, () => Promise.resolve(deps));
  return { code, stdout: out.join(''), stderr: err.join('') };
}
