// Reads `pnpm licenses list --prod --json` on stdin and writes the third-party list to stdout:
//   pnpm licenses list --prod --json | pnpm exec tsx scripts/third-party.ts > dist/third-party.json
// It fails on an empty or unreadable input, so that an image never ships without the list.
import { toThirdParty } from '../src/server/operations/third-party.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const list = toThirdParty(JSON.parse(await readStdin()));
if (list.length === 0) throw new Error('no production package found');
process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
