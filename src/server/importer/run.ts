import { t } from '../../shared/strings.js';
import { findUserByUsername } from '../accounts/index.js';
import { parseImportArgs, type ImportArgs } from './args.js';
import type { ImportDeps, ImportExitCode, ImportIo } from './index.js';
import { printable, safeCode } from './mapping.js';
import { openYourlsSource, SourceError, type SchemaProblem, type YourlsSource } from './source.js';

function schemaMessage(problem: SchemaProblem): string {
  switch (problem.kind) {
    case 'table':
      return t('importer.tableMissing', { table: printable(problem.table, 100) });
    case 'column':
      return t('importer.columnMissing', {
        column: problem.column,
        table: printable(problem.table, 100),
      });
    case 'keyword-collation':
      return t('importer.keywordNotCaseSensitive', { table: printable(problem.table, 100) });
    case 'keyword-length':
      return t('importer.keywordTooLong', { table: printable(problem.table, 100) });
    case 'shorturl-charset':
      return t('importer.shorturlUnsupported', { table: printable(problem.table, 100) });
  }
}

function connectionMessage(error: SourceError): string {
  if (error.code === 'CA_UNREADABLE') return t('importer.caUnreadable');
  if (error.code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') return t('importer.useSslVerify');
  return t('importer.cannotConnect', { code: error.code });
}

function stoppedMessage(error: unknown): string {
  const code =
    error instanceof SourceError
      ? error.code
      : safeCode(
          typeof error === 'object' && error !== null
            ? (error as { code?: unknown }).code
            : undefined,
        );
  return t('importer.stopped', { code });
}

const number = (value: number): string => value.toLocaleString('en-US');

/** Reads what the source holds and prints the counts; the import itself comes with later issues. */
async function readCounts(source: YourlsSource, io: ImportIo): Promise<void> {
  const links = await source.countLinks();
  const orphans = await source.countOrphans();
  io.stdout.write(
    [
      t('importer.foundTitle'),
      `${t('importer.foundLinks')}  ${number(links)}`,
      `${t('importer.foundOrphans')}  ${number(orphans)}`,
    ].join('\n') + '\n',
  );
}

async function importFrom(
  args: ImportArgs,
  io: ImportIo,
  deps: ImportDeps,
): Promise<ImportExitCode> {
  const owner = await findUserByUsername(deps.db, args.owner);
  if (owner === undefined) {
    io.stderr.write(`${t('importer.unknownOwner', { owner: printable(args.owner, 100) })}\n`);
    return 1;
  }

  let source: YourlsSource;
  try {
    source = await (deps.openSource ?? openYourlsSource)({
      target: args.source,
      password: args.password,
      prefix: args.prefix,
    });
  } catch (error) {
    io.stderr.write(
      `${error instanceof SourceError ? connectionMessage(error) : stoppedMessage(error)}\n`,
    );
    return 1;
  }

  try {
    const problems = await source.checkSchema();
    if (problems.length > 0) {
      for (const problem of problems) io.stderr.write(`${schemaMessage(problem)}\n`);
      return 1;
    }
    await readCounts(source, io);
    return 0;
  } catch (error) {
    io.stderr.write(`${stoppedMessage(error)}\n`);
    return 1;
  } finally {
    await source.close().catch(() => undefined);
  }
}

/**
 * Parses the arguments (exit 2 before anything is connected), then calls `prepare`, then reads
 * the YOURLS database. Never throws and never calls `process.exit`.
 */
export async function runImportCommand(
  argv: readonly string[],
  io: ImportIo,
  prepare: () => Promise<ImportDeps | null>,
): Promise<ImportExitCode> {
  const parsed = parseImportArgs(argv, io.env);
  if (parsed.kind === 'help') {
    io.stdout.write(`${t('importer.usage')}\n`);
    return 0;
  }
  if (parsed.kind === 'usage-error') {
    io.stderr.write(`${parsed.message}\n${t('importer.usage')}\n`);
    return 2;
  }
  for (const warning of parsed.warnings) io.stderr.write(`${warning}\n`);
  try {
    const deps = await prepare();
    if (deps === null) return 1;
    return await importFrom(parsed.args, io, deps);
  } catch (error) {
    io.stderr.write(`${stoppedMessage(error)}\n`);
    return 1;
  }
}
