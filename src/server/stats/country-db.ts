import { readFileSync } from 'node:fs';
import { Reader, type CountryResponse } from 'maxmind';
import { t } from '../../shared/strings.js';
import type { Logger } from '../operations/index.js';

/** Finds the country of an address. It answers null for anything it cannot place, and never throws. */
export interface CountryLookup {
  country(address: string): string | null;
}

const nowhere: CountryLookup = { country: () => null };

/** The country file of the image, `dist/country.mmdb`, seen from `dist/server/stats/`. */
const defaultFile = new URL('../../country.mmdb', import.meta.url);

/**
 * Reads the whole country file into memory once. A missing file is logged as a warning and an
 * unreadable or invalid one as an error, once each; both give a lookup that always answers null,
 * so clicks are still recorded. Nothing is looked up online.
 */
export function openCountryDb(
  file: URL = defaultFile,
  log?: Pick<Logger, 'warn' | 'error'>,
): CountryLookup {
  let reader: Reader<CountryResponse>;
  try {
    reader = new Reader<CountryResponse>(readFileSync(file));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (missing) log?.warn(t('stats.countryDbMissing'));
    else log?.error(t('stats.countryDbInvalid'));
    return nowhere;
  }
  return {
    country(address) {
      try {
        const code = reader.get(address)?.country?.iso_code;
        return typeof code === 'string' ? code : null;
      } catch {
        return null;
      }
    },
  };
}
