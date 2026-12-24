import { dayOf } from '../../shared/days.js';
import { checkKeyword, checkUrlForm, MAX_URL_LENGTH } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { findUserByUsername, OPERATOR, type UserRef } from '../accounts/index.js';
import { findByKeyword, findByUrl, LinkRefusal } from '../links/index.js';
import {
  audit,
  isDatabaseUnavailable,
  sqlStateOf,
  type AuditActor,
  type DbTransaction,
} from '../operations/index.js';
import { parseImportArgs, type ImportArgs } from './args.js';
import { DryRunLedger } from './dry-run.js';
import type { ImportDeps, ImportExitCode, ImportIo } from './index.js';
import {
  baseClicks,
  chooseCountry,
  cutTitle,
  isEventClick,
  parseYourlsTime,
  printable,
  referrerOf,
  retentionCutoff,
  safeCode,
  skipReasonOf,
  type SkipReason,
} from './mapping.js';
import {
  addToList,
  emptyTotals,
  formatProgress,
  formatRenameProgress,
  formatReport,
  linksSkipped,
  mergeTotals,
  type ImportTotals,
} from './report.js';
import {
  CLICK_PAGE_SIZE,
  openYourlsSource,
  SourceError,
  type SchemaProblem,
  type YourlsLink,
  type YourlsSource,
} from './source.js';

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
  if (error.code === 'SSL_REQUIRED_PUBLIC') return t('importer.sslRequiredResolved');
  if (error.code === 'PLAINTEXT_PUBLIC') return t('importer.plaintextPublic');
  return t('importer.cannotConnect', { code: error.code });
}

type ErrorCode =
  'owner' | 'connection' | 'schema' | 'database' | 'source' | 'unexpected' | 'interrupted';

/** Raised when the signal aborts the run; the open batch is rolled back. */
class Interrupted extends Error {}

/** Thrown at the end of a dry-run batch so that its transaction is rolled back. */
class DryRunRollback extends Error {}

/** stats answered that the link it was to count a click for does not exist: never expected. */
class ClickNotRecorded extends Error {}

/**
 * A short, safe code and the audit code for an unexpected error: a `SourceError` is `source`; a
 * PostgreSQL error (pg's `DatabaseError`, its SQLSTATE) or an unreachable database is `database`;
 * anything else, a Node code such as `EPIPE` included, is `unexpected`.
 */
export function describeFailure(error: unknown): { code: string; errorCode: ErrorCode } {
  let current: unknown = error;
  let code: string | undefined;
  for (let depth = 0; depth < 10 && typeof current === 'object' && current !== null; depth++) {
    if (current instanceof SourceError) return { code: current.code, errorCode: 'source' };
    const own = (current as { code?: unknown }).code;
    if (code === undefined && typeof own === 'string') code = own;
    current = (current as { cause?: unknown }).cause;
  }
  const sqlState = sqlStateOf(error);
  if (sqlState !== undefined) return { code: safeCode(sqlState), errorCode: 'database' };
  const safe = safeCode(code);
  if (isDatabaseUnavailable(error)) return { code: safe, errorCode: 'database' };
  const name = error instanceof Error ? error.constructor.name : '';
  const named = /^[A-Za-z0-9_]{1,64}$/.test(name) ? name : 'unknown';
  return { code: safe === 'unknown' ? named : safe, errorCode: 'unexpected' };
}

function unexpectedMessage(error: unknown, started: boolean): string {
  const { code } = describeFailure(error);
  return t(started ? 'importer.stoppedKept' : 'importer.stopped', { code });
}

interface RunState {
  args: ImportArgs;
  io: ImportIo;
  deps: ImportDeps;
  source: YourlsSource;
  owner: UserRef;
  totals: ImportTotals;
  ledger: DryRunLedger;
  /** YOURLS keywords that could not be used; handled in the rename pass. */
  renameKeywords: string[];
  /** Ids of the links this run created in committed batches: never "imported earlier". */
  createdIds: Set<number>;
  batches: number;
  /** Clicks at or after it become events, older ones daily counts; none with retention 0. */
  cutoff: Date | undefined;
}

/** What one batch learned; merged into the run only when the batch ends. */
interface BatchResult {
  totals: ImportTotals;
  renameKeywords: string[];
  ledger: { keyword: string; normalized: string }[];
  createdIds: number[];
}

function checkAborted(state: RunState): void {
  if (state.io.signal?.aborted === true) throw new Interrupted();
}

/**
 * A call to the YOURLS source raced against the signal, so that a signal during a long statement
 * rolls the open batch back at once; the source drops its connection when it is closed.
 */
async function fromSource<T>(
  state: RunState,
  call: (source: YourlsSource) => Promise<T>,
): Promise<T> {
  checkAborted(state);
  const signal = state.io.signal;
  if (signal === undefined) return call(state.source);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Interrupted());
    signal.addEventListener('abort', onAbort, { once: true });
    call(state.source)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function skip(result: BatchResult, link: YourlsLink, reason: SkipReason): void {
  result.totals.skipped[reason] += 1;
  result.totals.clicksSkippedLinks += link.clicks;
  addToList(result.totals.skippedList, { keyword: link.keyword, reason });
}

/**
 * Why the YOURLS keyword cannot be used here, or `undefined` when it can. `already_imported`
 * when a link with this keyword and this URL exists.
 */
async function keywordProblem(
  state: RunState,
  tx: DbTransaction,
  keyword: string,
  url: string,
): Promise<SkipReason | undefined> {
  const checked = checkKeyword(keyword);
  if (!checked.ok)
    return checked.code === 'keyword_reserved' ? 'keyword_reserved' : 'keyword_invalid';
  const found = await findByKeyword(tx, keyword);
  if (found !== undefined) return found.url === url ? 'already_imported' : 'keyword_taken';
  return state.ledger.hasKeyword(keyword) ? 'keyword_taken' : undefined;
}

/**
 * True when a link of the owner has this URL and creation time: the renamed result of an earlier
 * run. Links created by this run (also in the open batch) are left out.
 */
async function importedEarlierRenamed(
  state: RunState,
  tx: DbTransaction,
  result: BatchResult,
  url: string,
  createdAt: Date,
): Promise<boolean> {
  const same = await findByUrl(tx, url);
  return same.some(
    (entry) =>
      entry.createdBy === state.owner.id &&
      entry.createdAt.getTime() === createdAt.getTime() &&
      !state.createdIds.has(entry.id) &&
      !result.createdIds.includes(entry.id),
  );
}

/**
 * The clicks of the YOURLS keyword `keyword` for the link `linkId` just created in `tx`, read
 * 1,000 at a time. A click at or after the cut-off is one event with the coarse fields only; an
 * older one is counted per day in `SITE_TIMEZONE` and the days are written once at the end. The
 * address, user agent and referrer live only in the page being processed. A dry run counts and
 * writes nothing.
 */
async function importClicks(
  state: RunState,
  tx: DbTransaction,
  linkId: number,
  keyword: string,
  result: BatchResult,
): Promise<void> {
  const { deps, args, cutoff } = state;
  const days = new Map<string, number>();
  let afterId = 0;
  for (;;) {
    const page = await fromSource(state, (source) => source.readClicks(keyword, afterId));
    for (const click of page) {
      const occurredAt = parseYourlsTime(click.clickTime);
      if (isEventClick(occurredAt, cutoff)) {
        const derived = deps.stats.deriveClickFields(
          click.ipAddress === '' ? undefined : click.ipAddress,
          click.userAgent === '' ? undefined : click.userAgent,
          referrerOf(click.referrer),
        );
        const fields = { ...derived, country: chooseCountry(click.countryCode, derived.country) };
        if (!args.dryRun && !(await deps.stats.recordClick(linkId, fields, { occurredAt, tx }))) {
          throw new ClickNotRecorded();
        }
        result.totals.clicksEvents += 1;
      } else {
        const day = dayOf(occurredAt, deps.config.siteTimezone);
        days.set(day, (days.get(day) ?? 0) + 1);
        result.totals.clicksDaily += 1;
      }
    }
    if (page.length < CLICK_PAGE_SIZE) break;
    afterId = page[page.length - 1]?.clickId ?? afterId;
    checkAborted(state);
  }
  if (args.dryRun || days.size === 0) return;
  const entries = [...days].map(([day, count]) => ({ day, count }));
  if (!(await deps.stats.recordHistoricalDays(linkId, entries, { tx }))) {
    throw new ClickNotRecorded();
  }
}

/** One link of the first pass (`rename` false) or of the rename pass (true). */
async function importLink(
  state: RunState,
  tx: DbTransaction,
  link: YourlsLink,
  result: BatchResult,
  rename: boolean,
): Promise<void> {
  checkAborted(state);
  const { deps, args } = state;
  if (!rename) result.totals.linksRead += 1;
  const url = link.url.trim();
  if (link.urlLength > MAX_URL_LENGTH) return skip(result, link, 'url_too_long');
  const createdAt = parseYourlsTime(link.timestamp);

  let keyword: string | undefined;
  if (!rename) {
    keyword = link.keyword;
    const problem = await keywordProblem(state, tx, keyword, url);
    if (problem === 'already_imported') return skip(result, link, problem);
    if (problem !== undefined) {
      if (await importedEarlierRenamed(state, tx, result, url, createdAt)) {
        return skip(result, link, 'already_imported');
      }
      if (args.onConflict === 'rename') {
        result.renameKeywords.push(link.keyword);
        return;
      }
      return skip(result, link, problem);
    }
  }

  // A dry run's earlier batches are rolled back: the ledger stands in for what they created.
  const form = checkUrlForm(url);
  if (
    state.args.dryRun &&
    form.ok &&
    !deps.config.allowDuplicateUrls &&
    state.ledger.hasUrl(form.normalized)
  ) {
    return skip(result, link, 'url_duplicate');
  }

  const rows = await fromSource(state, (source) => source.countClicks(link.keyword));
  const base = baseClicks(link.clicks, rows);
  let created;
  try {
    const answer = await deps.links.createLink(
      { url, ...(keyword === undefined ? {} : { keyword }), title: cutTitle(link.title) },
      {
        actor: { id: state.owner.id, username: state.owner.username },
        createdAt,
        clickCount: base,
        skipTitleFetch: true,
        tx,
        audit: false,
      },
    );
    if (answer.outcome === 'existing') return skip(result, link, 'url_duplicate');
    created = answer.link;
  } catch (error) {
    if (!(error instanceof LinkRefusal)) throw error;
    const reason = skipReasonOf(error.code);
    if (reason === undefined) throw error;
    // A race with a live creation: the keyword is taken now.
    if (reason === 'keyword_taken' && !rename && args.onConflict === 'rename') {
      result.renameKeywords.push(link.keyword);
      return;
    }
    return skip(result, link, reason);
  }

  result.totals.linksImported += 1;
  result.createdIds.push(created.id);
  // The clicks of the YOURLS keyword, also for a renamed link; the counter's clicks without a log
  // row stay in the total only.
  await importClicks(state, tx, created.id, link.keyword, result);
  result.totals.clicksTotalsOnly += base;
  if (rename) {
    result.totals.linksRenamed += 1;
    addToList(result.totals.renamedList, { from: link.keyword, to: created.keyword });
  }
  if (rows > link.clicks) {
    addToList(result.totals.raisedList, { keyword: link.keyword, rows, clicks: link.clicks });
  }
  if (form.ok) result.ledger.push({ keyword: created.keyword, normalized: form.normalized });
}

/** Runs `work` in one transaction, committed, or rolled back at its end in a dry run. */
async function inBatch<T>(state: RunState, work: (tx: DbTransaction) => Promise<T>): Promise<T> {
  const { db } = state.deps;
  if (!state.args.dryRun) return db.transaction(work);
  let result: T | undefined;
  try {
    await db.transaction(async (tx) => {
      result = await work(tx);
      throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return result as T;
}

async function runBatch(
  state: RunState,
  links: readonly YourlsLink[],
  rename: boolean,
): Promise<void> {
  checkAborted(state);
  const result: BatchResult = {
    totals: emptyTotals(),
    renameKeywords: [],
    ledger: [],
    createdIds: [],
  };
  await inBatch(state, async (tx) => {
    for (const link of links) await importLink(state, tx, link, result, rename);
  });
  mergeTotals(state.totals, result.totals);
  state.renameKeywords.push(...result.renameKeywords);
  // A dry run's rows are rolled back: their ids are never found again.
  if (!state.args.dryRun) for (const id of result.createdIds) state.createdIds.add(id);
  if (state.args.dryRun) {
    for (const entry of result.ledger) state.ledger.add(entry.keyword, entry.normalized);
  }
  state.batches += 1;
  await state.deps.afterBatch?.(state.batches);
}

async function firstPass(state: RunState, total: number): Promise<void> {
  let after: string | undefined;
  for (;;) {
    checkAborted(state);
    const links = await fromSource(state, (source) =>
      source.readLinks(after, state.args.batchSize),
    );
    if (links.length === 0) return;
    await runBatch(state, links, false);
    state.io.stderr.write(`${formatProgress(state.batches, total, state.totals)}\n`);
    if (links.length < state.args.batchSize) return;
    after = links[links.length - 1]?.keyword;
  }
}

async function renamePass(state: RunState): Promise<void> {
  const keywords = [...state.renameKeywords];
  for (let start = 0; start < keywords.length; start += state.args.batchSize) {
    checkAborted(state);
    const links: YourlsLink[] = [];
    for (const keyword of keywords.slice(start, start + state.args.batchSize)) {
      const link = await fromSource(state, (source) => source.readLink(keyword));
      // The snapshot answered this keyword in the first pass: it cannot be gone.
      if (link === undefined) throw new Error('rename pass: keyword not found in the snapshot');
      links.push(link);
    }
    await runBatch(state, links, true);
    const done = Math.min(start + state.args.batchSize, keywords.length);
    state.io.stderr.write(`${formatRenameProgress(done, keywords.length)}\n`);
  }
}

async function importFrom(
  args: ImportArgs,
  io: ImportIo,
  deps: ImportDeps,
): Promise<ImportExitCode> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const durationMs = (): number => Math.max(0, now().getTime() - startedAt.getTime());
  const totals = emptyTotals();

  const writeAudit = (
    actor: AuditActor,
    status: 'completed' | 'failed' | 'interrupted',
    errorCode?: ErrorCode,
  ): void => {
    audit('import.completed', actor, {
      dryRun: args.dryRun,
      status,
      ...(errorCode === undefined ? {} : { errorCode }),
      linksRead: totals.linksRead,
      linksImported: totals.linksImported,
      linksRenamed: totals.linksRenamed,
      linksSkipped: linksSkipped(totals),
      clicksEvents: totals.clicksEvents,
      clicksDaily: totals.clicksDaily,
      clicksOrphan: totals.clicksOrphan,
      durationMs: durationMs(),
    });
  };
  const report = (stoppedEarly: boolean): void => {
    io.stdout.write(
      formatReport(totals, { dryRun: args.dryRun, stoppedEarly, durationMs: durationMs() }),
    );
  };

  const owner = await findUserByUsername(deps.db, args.owner);
  if (owner === undefined) {
    io.stderr.write(`${t('importer.unknownOwner', { owner: printable(args.owner, 100) })}\n`);
    writeAudit(OPERATOR, 'failed', 'owner');
    return 1;
  }
  const actor: AuditActor = { id: owner.id, username: owner.username };

  let source: YourlsSource;
  try {
    source = await (deps.openSource ?? openYourlsSource)({
      target: args.source,
      password: args.password,
      prefix: args.prefix,
    });
  } catch (error) {
    io.stderr.write(
      `${error instanceof SourceError ? connectionMessage(error) : unexpectedMessage(error, false)}\n`,
    );
    writeAudit(
      actor,
      'failed',
      error instanceof SourceError ? 'connection' : describeFailure(error).errorCode,
    );
    return 1;
  }

  // From here on a failure still prints the report so far.
  let reading = false;
  try {
    const problems = await source.checkSchema();
    if (problems.length > 0) {
      for (const problem of problems) io.stderr.write(`${schemaMessage(problem)}\n`);
      writeAudit(actor, 'failed', 'schema');
      return 1;
    }
    reading = true;
    const state: RunState = {
      args,
      io,
      deps,
      source,
      owner,
      totals,
      ledger: new DryRunLedger(),
      renameKeywords: [],
      createdIds: new Set(),
      batches: 0,
      cutoff: retentionCutoff(startedAt, deps.config.clickRetentionDays),
    };
    const total = await fromSource(state, (yourls) => yourls.countLinks());
    await firstPass(state, total);
    if (args.onConflict === 'rename') await renamePass(state);
    totals.clicksOrphan = await fromSource(state, (yourls) => yourls.countOrphans());
    report(false);
    writeAudit(actor, 'completed');
    return 0;
  } catch (error) {
    if (error instanceof Interrupted) {
      io.stderr.write(`${t('importer.interrupted')}\n`);
      if (reading) report(true);
      writeAudit(actor, 'interrupted', 'interrupted');
      return 1;
    }
    io.stderr.write(`${unexpectedMessage(error, reading)}\n`);
    if (reading) report(true);
    writeAudit(actor, 'failed', describeFailure(error).errorCode);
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
    io.stderr.write(`${unexpectedMessage(error, false)}\n`);
    return 1;
  }
}
