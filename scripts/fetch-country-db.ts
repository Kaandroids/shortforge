// Downloads the pinned DB-IP country file, checks it and writes it unpacked. Run by the Dockerfile:
//   pnpm exec tsx scripts/fetch-country-db.ts scripts/country-db.json /tmp/country.mmdb
// The output is written only after the checksum and the probe passed; any failure exits non-zero.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseCountryPin, verifyCountryFile } from '../src/server/stats/country-file.js';

/** The longest the download may take, and the most it may hold (32 MB). */
export const TIMEOUT_MS = 120_000;
export const MAX_DOWNLOAD_BYTES = 33_554_432;

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  if (!response.ok || response.body === null) {
    throw new Error(`download failed: HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_DOWNLOAD_BYTES) throw new Error('download failed: more than 32 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Reads the pin, downloads, verifies and writes `output`. Throws on any failure, writing nothing. */
export async function fetchCountryDb(
  pinFile: string,
  output: string,
  options: { allowLocalHttp?: boolean } = {},
): Promise<void> {
  const pin = parseCountryPin(JSON.parse(readFileSync(pinFile, 'utf8')), options);
  const file = verifyCountryFile(await download(pin.url), pin);
  const temporary = `${output}.part`;
  try {
    writeFileSync(temporary, file);
    renameSync(temporary, output);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pinFile, output] = process.argv.slice(2);
  if (pinFile === undefined || output === undefined) {
    console.error('usage: fetch-country-db.ts <country-db.json> <output.mmdb>');
    process.exit(2);
  }
  try {
    await fetchCountryDb(pinFile, output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
