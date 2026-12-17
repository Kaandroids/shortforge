import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Reader, type CountryResponse } from 'maxmind';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_ADDRESSES, writeCountryFixture } from './mmdb.js';

describe('the country fixture writer, read by the real maxmind reader', () => {
  let dir: string;
  let reader: Reader<CountryResponse>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sf-mmdb-'));
    const file = join(dir, 'country.mmdb');
    writeCountryFixture(file);
    reader = new Reader(readFileSync(file));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the three networks of the fixture', () => {
    expect(reader.get(FIXTURE_ADDRESSES.gb)?.country?.iso_code).toBe('GB');
    expect(reader.get('81.2.69.0')?.country?.iso_code).toBe('GB');
    expect(reader.get('81.2.69.255')?.country?.iso_code).toBe('GB');
    expect(reader.get(FIXTURE_ADDRESSES.jp)?.country?.iso_code).toBe('JP');
    expect(reader.get('2001:218:ffff::1')?.country?.iso_code).toBe('JP');
    expect(reader.get(FIXTURE_ADDRESSES.us)?.country?.iso_code).toBe('US');
  });

  it('answers nothing outside them', () => {
    for (const address of [
      '81.2.70.1',
      '81.2.68.255',
      '10.0.0.1',
      '8.8.8.8',
      '2001:219::1',
      '::1',
    ]) {
      expect(reader.get(address)).toBeNull();
    }
  });

  it('can write other networks', () => {
    const file = join(dir, 'other.mmdb');
    writeCountryFixture(file, [
      { cidr: '10.0.0.0/8', country: 'DE' },
      { cidr: '11.1.0.0/16', country: 'FR' },
    ]);
    const other = new Reader<CountryResponse>(readFileSync(file));
    expect(other.get('10.2.3.4')?.country?.iso_code).toBe('DE');
    expect(other.get('11.1.3.4')?.country?.iso_code).toBe('FR');
    expect(other.get('12.0.0.1')).toBeNull();
  });
});
