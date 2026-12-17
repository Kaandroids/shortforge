import { describe, expect, it } from 'vitest';
import { DryRunLedger } from './dry-run.js';

describe('DryRunLedger', () => {
  it('knows the keywords and the normalised URLs it was given, case-sensitively', () => {
    const ledger = new DryRunLedger();
    expect(ledger.hasKeyword('abc')).toBe(false);
    expect(ledger.hasUrl('https://example.test/a')).toBe(false);
    ledger.add('abc', 'https://example.test/a');
    expect(ledger.hasKeyword('abc')).toBe(true);
    expect(ledger.hasKeyword('ABC')).toBe(false);
    expect(ledger.hasUrl('https://example.test/a')).toBe(true);
    expect(ledger.hasUrl('https://example.test/b')).toBe(false);
  });

  it('keeps no URL text: only a fixed-size hash per link', () => {
    const ledger = new DryRunLedger();
    ledger.add('abc', `https://example.test/${'x'.repeat(2000)}`);
    expect(JSON.stringify(ledger)).not.toContain('example.test');
  });
});
