import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_ADDRESSES, writeCountryFixture } from '../test/mmdb.js';
import { parseCountryPin, verifyCountryFile, type CountryPin } from './country-file.js';

const dir = mkdtempSync(join(tmpdir(), 'sf-country-file-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fixturePath = join(dir, 'fixture.mmdb');
writeCountryFixture(fixturePath);
const fixture = readFileSync(fixturePath);

function pinFor(gz: Buffer, overrides: Partial<CountryPin> = {}): CountryPin {
  return {
    month: '2026-12',
    url: 'https://download.db-ip.com/free/dbip-country-lite-2026-12.mmdb.gz',
    sha256: createHash('sha256').update(gz).digest('hex'),
    probe: { address: FIXTURE_ADDRESSES.gb, country: 'GB' },
    ...overrides,
  };
}

describe('verifyCountryFile', () => {
  const gz = gzipSync(fixture);

  it('returns the unpacked file when the checksum and the probe are right', () => {
    expect(verifyCountryFile(gz, pinFor(gz)).equals(fixture)).toBe(true);
  });

  it('fails on a wrong checksum before unpacking, naming the cause', () => {
    // Not even gzip: only the checksum check can be what fails.
    const junk = Buffer.from('not a gzip file');
    expect(() => verifyCountryFile(junk, pinFor(gz))).toThrow(/checksum mismatch/);
  });

  it('fails on a gzip that is not an MMDB file', () => {
    const bad = gzipSync(Buffer.from('this is not a database'));
    expect(() => verifyCountryFile(bad, pinFor(bad))).toThrow(/not a readable country database/);
  });

  it('fails on data that is not gzip, with the right checksum', () => {
    const bad = Buffer.from('plain text');
    expect(() => verifyCountryFile(bad, pinFor(bad))).toThrow(/cannot be unpacked/);
  });

  it('fails when the probe answers another country, or nothing', () => {
    expect(() =>
      verifyCountryFile(
        gz,
        pinFor(gz, { probe: { address: FIXTURE_ADDRESSES.gb, country: 'US' } }),
      ),
    ).toThrow(/probe mismatch: 81\.2\.69\.160 should be US, got GB/);
    expect(() =>
      verifyCountryFile(gz, pinFor(gz, { probe: { address: '10.1.2.3', country: 'US' } })),
    ).toThrow(/got nothing/);
  });

  it('fails when the unpacked file is larger than 256 MB', () => {
    // 257 repeated chunks of 1 MB pack to about 250 KB.
    const chunk = Buffer.alloc(1024 * 1024);
    const big = gzipSync(Buffer.concat(Array.from({ length: 257 }, () => chunk)));
    expect(() => verifyCountryFile(big, pinFor(big))).toThrow(/cannot be unpacked/);
  });
});

describe('parseCountryPin', () => {
  const valid = {
    month: '2026-12',
    url: 'https://download.db-ip.com/free/dbip-country-lite-2026-12.mmdb.gz',
    sha256: 'a'.repeat(64),
    probe: { address: '8.8.8.8', country: 'US' },
  };

  it('accepts a valid pin', () => {
    expect(parseCountryPin(valid)).toEqual(valid);
  });

  it('refuses a local http address by default, and accepts it only with the option', () => {
    const local = { ...valid, url: 'http://127.0.0.1:8080/x.gz' };
    expect(() => parseCountryPin(local)).toThrow(/url/);
    expect(() => parseCountryPin(local, { allowLocalHttp: true })).not.toThrow();
  });

  it('refuses every other address that is not https', () => {
    for (const url of [
      'http://download.db-ip.com/x.gz',
      'ftp://x/y',
      'nonsense',
      'https://u:p@h/x',
    ]) {
      expect(() => parseCountryPin({ ...valid, url })).toThrow(/url/);
    }
  });

  it('refuses a bad month, checksum, probe or extra key', () => {
    expect(() => parseCountryPin({ ...valid, month: '2026-13' })).toThrow(/month/);
    expect(() => parseCountryPin({ ...valid, sha256: 'A'.repeat(64) })).toThrow(/sha256/);
    expect(() => parseCountryPin({ ...valid, sha256: 'a'.repeat(63) })).toThrow(/sha256/);
    expect(() => parseCountryPin({ ...valid, probe: { address: '', country: 'US' } })).toThrow(
      /probe/,
    );
    expect(() =>
      parseCountryPin({ ...valid, probe: { address: '8.8.8.8', country: 'us' } }),
    ).toThrow(/probe/);
    expect(() => parseCountryPin({ ...valid, extra: 1 })).toThrow(/exactly/);
    expect(() => parseCountryPin(null)).toThrow(/exactly/);
    expect(() => parseCountryPin([])).toThrow(/exactly/);
  });

  it('accepts the pin that is committed', () => {
    const file = new URL('../../../scripts/country-db.json', import.meta.url);
    expect(() => parseCountryPin(JSON.parse(readFileSync(file, 'utf8')))).not.toThrow();
  });
});
