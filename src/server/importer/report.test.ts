import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addToList,
  emptyTotals,
  formatDuration,
  formatProgress,
  formatRenameProgress,
  formatReport,
  LIST_CAP,
  mergeTotals,
} from './report.js';

const options = { dryRun: false, stoppedEarly: false, durationMs: 192_000 };

describe('formatReport', () => {
  it('prints the counts of the design, skip reasons only above 0 and in the fixed order', () => {
    const totals = emptyTotals();
    totals.linksRead = 1204;
    totals.linksImported = 1187;
    totals.linksRenamed = 3;
    totals.skipped.url_duplicate = 14;
    totals.skipped.url_scheme = 2;
    totals.skipped.keyword_reserved = 1;
    totals.clicksOrphan = 88;
    totals.raisedList.total = 1;
    totals.raisedList.items.push({ keyword: 'ABC', rows: 5, clicks: 3 });
    expect(formatReport(totals, options).split('\n').slice(0, 12)).toEqual([
      'YOURLS import report',
      'Links read                        1,204',
      'Links imported                    1,187   (of which renamed: 3)',
      'Links skipped                        17   url_scheme 2, keyword_reserved 1, url_duplicate 14',
      'Clicks imported as events             0',
      'Clicks folded into daily counts       0',
      'Clicks only in link totals            0',
      'Clicks of skipped links               0',
      'Orphan clicks                        88',
      'Totals raised above YOURLS       1 link',
      'Duration                        00:03:12',
      'Total raised:',
    ]);
  });

  it('marks a dry run in the title and an early stop on the next line', () => {
    const text = formatReport(emptyTotals(), { dryRun: true, stoppedEarly: true, durationMs: 0 });
    expect(text.split('\n').slice(0, 2)).toEqual([
      'YOURLS import report (dry run: nothing was written)',
      'Stopped early: the numbers cover the batches committed so far.',
    ]);
    expect(formatReport(emptyTotals(), options)).not.toContain('Stopped early');
    expect(formatReport(emptyTotals(), options)).not.toContain('dry run');
  });

  it('writes no skip text for 0 skipped links and no renamed note for 0 renamed', () => {
    const text = formatReport(emptyTotals(), options);
    expect(text).toMatch(/^Links skipped\s+0$/m);
    expect(text).toMatch(/^Links imported\s+0$/m);
    expect(text).toMatch(/^Totals raised above YOURLS\s+0 links$/m);
  });

  it('lists keywords through printable, so that a terminal sequence is escaped', () => {
    const totals = emptyTotals();
    addToList(totals.skippedList, { keyword: 'a\u001b[31mb', reason: 'keyword_invalid' });
    addToList(totals.renamedList, { from: 'x y', to: 'abcdef' });
    const text = formatReport(totals, options);
    expect(text).not.toContain('\u001b');
    expect(text).toContain('Skipped:\n  a\\u{1b}\\u{5b}31mb  keyword_invalid\n');
    expect(text).toContain('Renamed:\n  x\\u{20}y -> abcdef\n');
  });

  it('ends a list of more than 1,000 lines with "and N more"', () => {
    const totals = emptyTotals();
    for (let index = 0; index < LIST_CAP + 1; index++) {
      addToList(totals.skippedList, { keyword: `k${index}`, reason: 'url_duplicate' });
    }
    const lines = formatReport(totals, options).split('\n');
    const start = lines.indexOf('Skipped:');
    expect(
      lines.slice(start + 1, start + 1 + LIST_CAP).every((l) => l.endsWith('url_duplicate')),
    ).toBe(true);
    expect(lines[start + 1 + LIST_CAP]).toBe('  and 1 more');
    expect(totals.skippedList.items).toHaveLength(LIST_CAP);
    expect(totals.skippedList.total).toBe(LIST_CAP + 1);
  });

  it('prints the raised list with both numbers', () => {
    const totals = emptyTotals();
    addToList(totals.raisedList, { keyword: 'ABC', rows: 1234, clicks: 3 });
    expect(formatReport(totals, options)).toContain(
      'Total raised:\n  ABC  1,234 logged clicks, YOURLS counted 3\n',
    );
  });
});

describe('formatDuration', () => {
  it('writes hours, minutes and seconds', () => {
    expect(formatDuration(0)).toBe('00:00:00');
    expect(formatDuration(192_999)).toBe('00:03:12');
    expect(formatDuration(3_661_000)).toBe('01:01:01');
    expect(formatDuration(-5)).toBe('00:00:00');
  });
});

describe('mergeTotals', () => {
  it('adds counts and lists and keeps the list cap', () => {
    const into = emptyTotals();
    const from = emptyTotals();
    for (let index = 0; index < LIST_CAP; index++) {
      addToList(into.skippedList, { keyword: `a${index}`, reason: 'url_scheme' });
    }
    addToList(from.skippedList, { keyword: 'b', reason: 'url_scheme' });
    from.skipped.url_scheme = 1;
    from.linksRead = 2;
    mergeTotals(into, from);
    expect(into.skipped.url_scheme).toBe(1);
    expect(into.linksRead).toBe(2);
    expect(into.skippedList.items).toHaveLength(LIST_CAP);
    expect(into.skippedList.total).toBe(LIST_CAP + 1);
  });
});

describe('the click lines of the report', () => {
  it('print each click count of a run', () => {
    const totals = emptyTotals();
    totals.clicksEvents = 48_210;
    totals.clicksDaily = 121_930;
    totals.clicksTotalsOnly = 205;
    totals.clicksSkippedLinks = 340;
    totals.clicksOrphan = 88;
    expect(formatReport(totals, options).split('\n').slice(4, 9)).toEqual([
      'Clicks imported as events        48,210',
      'Clicks folded into daily counts 121,930',
      'Clicks only in link totals          205',
      'Clicks of skipped links             340',
      'Orphan clicks                        88',
    ]);
  });

  it('are counted in the progress line, events and days together', () => {
    const totals = emptyTotals();
    totals.linksRead = 3;
    totals.linksImported = 3;
    totals.clicksEvents = 1_000;
    totals.clicksDaily = 500;
    expect(formatProgress(1, 3, totals)).toBe(
      'Batch 1: 3 of 3 links read, 3 imported, 0 skipped, 1,500 clicks.',
    );
  });
});

describe('progress lines', () => {
  it('shows counts only', () => {
    const totals = emptyTotals();
    totals.linksRead = 100;
    totals.linksImported = 90;
    totals.skipped.url_scheme = 10;
    expect(formatProgress(1, 1234, totals)).toBe(
      'Batch 1: 100 of 1,234 links read, 90 imported, 10 skipped, 0 clicks.',
    );
    expect(formatRenameProgress(3, 12)).toBe('Renaming: 3 of 12.');
  });
});

describe('the example report of the README', () => {
  it('is shown in the README in the form the importer prints', () => {
    const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
    const moving = readme.slice(readme.indexOf('\n## Moving from YOURLS\n'));
    const example = /```text\n(YOURLS import report[\s\S]*?)```/.exec(moving)?.[1] ?? '';
    const totals = emptyTotals();
    Object.assign(totals, {
      linksRead: 1204,
      linksImported: 1187,
      linksRenamed: 3,
      clicksEvents: 48_210,
      clicksDaily: 121_930,
      clicksTotalsOnly: 205,
      clicksSkippedLinks: 340,
      clicksOrphan: 88,
    });
    totals.skipped.url_scheme = 2;
    totals.skipped.keyword_reserved = 1;
    totals.skipped.url_duplicate = 14;
    totals.raisedList.total = 1;
    const printed = formatReport(totals, {
      dryRun: true,
      stoppedEarly: false,
      durationMs: 192_000,
    });
    expect(example).toBe(`${printed.split('\n').slice(0, 11).join('\n')}\n`);
  });
});
