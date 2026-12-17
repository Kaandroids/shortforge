import { t } from '../../shared/strings.js';
import { printable, SKIP_REASONS, type SkipReason } from './mapping.js';

/** Each list of the report keeps at most this many lines; the rest is only counted. */
export const LIST_CAP = 1000;

export interface CappedList<T> {
  /** The first `LIST_CAP` entries. */
  items: T[];
  /** How many entries there were in all. */
  total: number;
}

export interface SkippedEntry {
  keyword: string;
  reason: SkipReason;
}
export interface RenamedEntry {
  from: string;
  to: string;
}
export interface RaisedEntry {
  keyword: string;
  rows: number;
  clicks: number;
}

/** What a run counted. Keywords only: never a URL, a title or an address. */
export interface ImportTotals {
  linksRead: number;
  linksImported: number;
  linksRenamed: number;
  skipped: Record<SkipReason, number>;
  clicksEvents: number;
  clicksDaily: number;
  clicksTotalsOnly: number;
  clicksSkippedLinks: number;
  clicksOrphan: number;
  skippedList: CappedList<SkippedEntry>;
  renamedList: CappedList<RenamedEntry>;
  raisedList: CappedList<RaisedEntry>;
}

export function emptyTotals(): ImportTotals {
  const skipped = {} as Record<SkipReason, number>;
  for (const reason of SKIP_REASONS) skipped[reason] = 0;
  return {
    linksRead: 0,
    linksImported: 0,
    linksRenamed: 0,
    skipped,
    clicksEvents: 0,
    clicksDaily: 0,
    clicksTotalsOnly: 0,
    clicksSkippedLinks: 0,
    clicksOrphan: 0,
    skippedList: { items: [], total: 0 },
    renamedList: { items: [], total: 0 },
    raisedList: { items: [], total: 0 },
  };
}

export function linksSkipped(totals: ImportTotals): number {
  return SKIP_REASONS.reduce((sum, reason) => sum + totals.skipped[reason], 0);
}

export function addToList<T>(list: CappedList<T>, entry: T): void {
  list.total += 1;
  if (list.items.length < LIST_CAP) list.items.push(entry);
}

/** Adds the counts and lists of a finished batch to the run's totals. */
export function mergeTotals(into: ImportTotals, from: ImportTotals): void {
  into.linksRead += from.linksRead;
  into.linksImported += from.linksImported;
  into.linksRenamed += from.linksRenamed;
  for (const reason of SKIP_REASONS) into.skipped[reason] += from.skipped[reason];
  into.clicksEvents += from.clicksEvents;
  into.clicksDaily += from.clicksDaily;
  into.clicksTotalsOnly += from.clicksTotalsOnly;
  into.clicksSkippedLinks += from.clicksSkippedLinks;
  into.clicksOrphan += from.clicksOrphan;
  for (const key of ['skippedList', 'renamedList', 'raisedList'] as const) {
    const target = into[key] as CappedList<unknown>;
    const source = from[key] as CappedList<unknown>;
    for (const entry of source.items) {
      if (target.items.length < LIST_CAP) target.items.push(entry);
    }
    target.total += source.total;
  }
}

const number = (value: number): string => value.toLocaleString('en-US');
const LABEL_WIDTH = 31;
const NUMBER_WIDTH = 7;

function line(label: string, value: string, note?: string): string {
  const text = `${label.padEnd(LABEL_WIDTH)} ${value.padStart(NUMBER_WIDTH)}`;
  return note === undefined ? text : `${text}   ${note}`;
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const part = (value: number): string => String(value).padStart(2, '0');
  return `${part(Math.floor(seconds / 3600))}:${part(Math.floor((seconds % 3600) / 60))}:${part(seconds % 60)}`;
}

function listLines<T>(title: string, list: CappedList<T>, show: (entry: T) => string): string[] {
  if (list.total === 0) return [];
  const lines = [title, ...list.items.map((entry) => `  ${show(entry)}`)];
  if (list.total > list.items.length) {
    lines.push(`  ${t('importer.report.more', { count: number(list.total - list.items.length) })}`);
  }
  return lines;
}

export interface ReportOptions {
  dryRun: boolean;
  /** The run failed or was interrupted: the numbers cover the committed batches only. */
  stoppedEarly: boolean;
  durationMs: number;
}

/** The text report: counts, then the lists of skipped, renamed and raised links. Keywords only. */
export function formatReport(totals: ImportTotals, options: ReportOptions): string {
  const skipped = linksSkipped(totals);
  const reasons = SKIP_REASONS.filter((reason) => totals.skipped[reason] > 0)
    .map((reason) => `${reason} ${totals.skipped[reason]}`)
    .join(', ');
  const raised = totals.raisedList.total;
  const lines = [
    t('importer.report.title') + (options.dryRun ? t('importer.report.dryRun') : ''),
    ...(options.stoppedEarly ? [t('importer.report.stoppedEarly')] : []),
    line(t('importer.report.linksRead'), number(totals.linksRead)),
    line(
      t('importer.report.linksImported'),
      number(totals.linksImported),
      totals.linksRenamed > 0
        ? t('importer.report.renamed', { count: number(totals.linksRenamed) })
        : undefined,
    ),
    line(t('importer.report.linksSkipped'), number(skipped), skipped > 0 ? reasons : undefined),
    line(t('importer.report.clicksEvents'), number(totals.clicksEvents)),
    line(t('importer.report.clicksDaily'), number(totals.clicksDaily)),
    line(t('importer.report.clicksTotalsOnly'), number(totals.clicksTotalsOnly)),
    line(t('importer.report.clicksSkippedLinks'), number(totals.clicksSkippedLinks)),
    line(t('importer.report.clicksOrphan'), number(totals.clicksOrphan)),
    line(
      t('importer.report.totalsRaised'),
      t(raised === 1 ? 'importer.report.links.one' : 'importer.report.links.other', {
        count: number(raised),
      }),
    ),
    line(t('importer.report.duration'), formatDuration(options.durationMs)),
    ...listLines(
      t('importer.report.skippedList'),
      totals.skippedList,
      (entry) => `${printable(entry.keyword, 100)}  ${entry.reason}`,
    ),
    ...listLines(
      t('importer.report.renamedList'),
      totals.renamedList,
      (entry) => `${printable(entry.from, 100)} -> ${printable(entry.to, 100)}`,
    ),
    ...listLines(t('importer.report.raisedList'), totals.raisedList, (entry) =>
      t('importer.report.raisedLine', {
        keyword: printable(entry.keyword, 100),
        rows: number(entry.rows),
        clicks: number(entry.clicks),
      }),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

/** The progress line printed on stderr after each batch of the first pass. */
export function formatProgress(batch: number, total: number, totals: ImportTotals): string {
  return t('importer.progress', {
    batch,
    read: number(totals.linksRead),
    total: number(total),
    imported: number(totals.linksImported),
    skipped: number(linksSkipped(totals)),
    clicks: number(totals.clicksEvents + totals.clicksDaily),
  });
}

/** The progress line of the rename pass. */
export function formatRenameProgress(done: number, count: number): string {
  return t('importer.progressRename', { done: number(done), count: number(count) });
}
