import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { createDatabase } from './database.js';
import { readVersion } from './version.js';

const port = Number(process.env['PORT'] ?? 3000);
const database = createDatabase(process.env['DATABASE_URL']);

const app = await buildApp({
  version: readVersion(),
  checkDatabase: database.check,
  webRoot: fileURLToPath(new URL('../web', import.meta.url)),
  ...(process.env['LOG_LEVEL'] ? { logLevel: process.env['LOG_LEVEL'] } : {}),
});

async function shutdown(): Promise<void> {
  await app.close();
  await database.close();
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());

await app.listen({ port, host: '0.0.0.0' });
