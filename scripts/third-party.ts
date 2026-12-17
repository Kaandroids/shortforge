// Reads `pnpm licenses list --prod --json` on stdin and writes the third-party list to stdout:
//   pnpm licenses list --prod --json | pnpm exec tsx scripts/third-party.ts > dist/third-party.json
// The list also holds the DB-IP country database, with the month of scripts/country-db.json.
// It fails on an empty or unreadable input, so that an image never ships without the list.
import { readFileSync } from 'node:fs';
import { countryDbComponent, toThirdParty } from '../src/server/operations/third-party.js';
import { parseCountryPin } from '../src/server/stats/country-file.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const packages: unknown = JSON.parse(await readStdin());
if (toThirdParty(packages).length === 0) throw new Error('no production package found');
const pin = parseCountryPin(
  JSON.parse(readFileSync(new URL('./country-db.json', import.meta.url), 'utf8')),
);
const list = toThirdParty(packages, [countryDbComponent(pin.month)]);
process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
