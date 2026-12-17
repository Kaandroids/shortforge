// Checks the DB-IP country file at image build. This file imports only `node:*` and `maxmind`, so
// the Docker `country` stage can run it with nothing else of the source (docs/adr/0020).
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Reader, type CountryResponse } from 'maxmind';

/** The pinned database: one monthly file, its checksum, and an address with its known country. */
export interface CountryPin {
  /** The release month, `YYYY-MM`. */
  month: string;
  url: string;
  /** SHA-256 of the downloaded `.gz`, 64 lower-case hexadecimal digits. */
  sha256: string;
  probe: { address: string; country: string };
}

/** The most the unpacked file may be: 256 MB. The real file is about 8 MB. */
export const MAX_UNPACKED_BYTES = 268_435_456;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** Where the file may come from: HTTPS only, or also a local stub server when `allowLocalHttp`. */
function isAllowedUrl(text: string, allowLocalHttp: boolean): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  return (
    url.protocol === 'https:' ||
    (allowLocalHttp && url.protocol === 'http:' && url.hostname === '127.0.0.1')
  );
}

/** Validates the content of `scripts/country-db.json`. Throws an `Error` that names the field. */
export function parseCountryPin(
  json: unknown,
  options: { allowLocalHttp?: boolean } = {},
): CountryPin {
  if (!isRecord(json) || !hasKeys(json, ['month', 'url', 'sha256', 'probe'])) {
    throw new Error('country pin: expected exactly month, url, sha256 and probe');
  }
  const { month, url, sha256, probe } = json;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('country pin: month must be YYYY-MM');
  }
  if (typeof url !== 'string' || !isAllowedUrl(url, options.allowLocalHttp === true)) {
    throw new Error('country pin: url must be an https address');
  }
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error('country pin: sha256 must be 64 lower-case hexadecimal digits');
  }
  if (!isRecord(probe) || !hasKeys(probe, ['address', 'country'])) {
    throw new Error('country pin: probe must hold address and country');
  }
  if (typeof probe['address'] !== 'string' || probe['address'] === '') {
    throw new Error('country pin: probe address must be a string');
  }
  if (typeof probe['country'] !== 'string' || !/^[A-Z]{2}$/.test(probe['country'])) {
    throw new Error('country pin: probe country must be two upper-case letters');
  }
  return { month, url, sha256, probe: { address: probe['address'], country: probe['country'] } };
}

/**
 * Checks a downloaded `.gz` against the pin and returns the unpacked MMDB file. The checksum is
 * checked before anything is unpacked; the unpacked size is capped at 256 MB; the file must open
 * with the `maxmind` reader and place the probe address in the pinned country. Throws an `Error`
 * whose message names the cause.
 */
export function verifyCountryFile(gz: Uint8Array, pin: CountryPin): Buffer {
  const actual = createHash('sha256').update(gz).digest('hex');
  if (actual !== pin.sha256) {
    throw new Error(`checksum mismatch: expected ${pin.sha256}, got ${actual}`);
  }
  let file: Buffer;
  try {
    file = gunzipSync(gz, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    throw new Error(`the download cannot be unpacked (at most 256 MB): ${reason}`, {
      cause: error,
    });
  }
  let country: string | undefined;
  try {
    country = new Reader<CountryResponse>(file).get(pin.probe.address)?.country?.iso_code;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    throw new Error(`the file is not a readable country database: ${reason}`, {
      cause: error,
    });
  }
  if (country !== pin.probe.country) {
    throw new Error(
      `probe mismatch: ${pin.probe.address} should be ${pin.probe.country}, got ${country ?? 'nothing'}`,
    );
  }
  return file;
}
