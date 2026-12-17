import { t } from '../../shared/strings.js';
import { printable } from './mapping.js';
import { parseSourceUrl, type SourceTarget } from './source-url.js';

export type OnConflict = 'skip' | 'rename';

export interface ImportArgs {
  source: SourceTarget;
  /** From `YOURLS_MYSQL_PASSWORD` only. */
  password: string | undefined;
  prefix: string;
  owner: string;
  dryRun: boolean;
  onConflict: OnConflict;
  batchSize: number;
}

export type ParsedImportArgs =
  | { kind: 'run'; args: ImportArgs; warnings: string[] }
  | { kind: 'help' }
  | { kind: 'usage-error'; message: string };

const fail = (message: string): ParsedImportArgs => ({ kind: 'usage-error', message });

const valueFlags = ['--mysql-url', '--prefix', '--owner', '--on-conflict', '--batch-size'] as const;
const prefixPattern = /^[A-Za-z0-9_]{0,64}$/;
const batchSizePattern = /^[0-9]{1,4}$/;

/**
 * Parses the arguments of `import-yourls` without connecting to anything. A flag takes its value
 * as the next argument or after `=`; a flag given twice is an error. The password is read from
 * `YOURLS_MYSQL_PASSWORD` and from nowhere else.
 */
export function parseImportArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): ParsedImportArgs {
  const values = new Map<string, string | undefined>();
  let dryRun = false;
  let dryRunSeen = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? '';
    if (!argument.startsWith('-')) {
      return fail(t('importer.unexpectedArgument', { position: index + 1 }));
    }
    const equals = argument.indexOf('=');
    const name = equals < 0 ? argument : argument.slice(0, equals);
    const inline = equals < 0 ? undefined : argument.slice(equals + 1);
    const shown = printable(name, 40);
    if (name === '--help' || name === '-h') {
      if (inline !== undefined) return fail(t('importer.flagTakesNoValue', { name: shown }));
      return { kind: 'help' };
    }
    if (name === '--dry-run') {
      if (inline !== undefined) return fail(t('importer.flagTakesNoValue', { name: shown }));
      if (dryRunSeen) return fail(t('importer.repeatedArgument', { name: shown }));
      dryRunSeen = true;
      dryRun = true;
      continue;
    }
    if (!(valueFlags as readonly string[]).includes(name)) {
      return fail(t('importer.unknownArgument', { name: shown }));
    }
    if (values.has(name)) return fail(t('importer.repeatedArgument', { name: shown }));
    if (inline !== undefined) {
      values.set(name, inline);
    } else {
      const next = argv[index + 1];
      // The next argument is the value unless it is another flag; `--prefix ""` is a value.
      if (next !== undefined && !next.startsWith('-')) {
        values.set(name, next);
        index += 1;
      } else {
        values.set(name, undefined);
      }
    }
  }

  const prefix = values.has('--prefix') ? values.get('--prefix') : 'yourls_';
  if (prefix === undefined || !prefixPattern.test(prefix)) return fail(t('importer.prefixInvalid'));

  const batchText = values.has('--batch-size') ? values.get('--batch-size') : '100';
  const batchSize =
    batchText !== undefined && batchSizePattern.test(batchText) ? Number(batchText) : 0;
  if (batchSize < 1 || batchSize > 1000) return fail(t('importer.batchSizeInvalid'));

  const onConflict = values.has('--on-conflict') ? values.get('--on-conflict') : 'skip';
  if (onConflict !== 'skip' && onConflict !== 'rename')
    return fail(t('importer.onConflictInvalid'));

  const owner = values.get('--owner');
  if (owner === undefined || owner === '') return fail(t('importer.ownerRequired'));

  const flagUrl = values.get('--mysql-url');
  const rawUrl = values.has('--mysql-url') ? flagUrl : emptyAsUndefined(env['YOURLS_MYSQL_URL']);
  if (rawUrl === undefined || rawUrl === '') {
    // `--mysql-url` without a usable value is a bad URL; no flag and no variable is a missing one.
    return fail(
      values.has('--mysql-url')
        ? t('importer.urlInvalid', { rule: t('importer.rule.shape') })
        : t('importer.noUrl'),
    );
  }
  const source = parseSourceUrl(rawUrl);
  if (!source.ok) return fail(source.message);

  return {
    kind: 'run',
    warnings: source.warnings,
    args: {
      source: source.target,
      password: emptyAsUndefined(env['YOURLS_MYSQL_PASSWORD']),
      prefix,
      owner,
      dryRun,
      onConflict,
      batchSize,
    },
  };
}

function emptyAsUndefined(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}
