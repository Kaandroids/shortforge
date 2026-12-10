// Entry of the `shortforge` command. The Node.js check comes first and everything else is
// imported afterwards, so that an unsupported Node.js version stops with this message and
// not with a syntax or import error from a dependency.
if (!process.versions.node.startsWith('22.')) {
  process.stderr.write(`Shortforge needs Node.js 22; this is Node.js ${process.versions.node}.\n`);
  process.exit(1);
}

process.env['TZ'] = 'UTC';

const usage = 'Usage: shortforge serve';

/** Runs the command given on the command line; resolves with the exit code, or never for `serve`. */
async function runCli(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if ((command === undefined || command === 'serve') && rest.length === 0) {
    await serve();
    return 0;
  }
  process.stderr.write(`${usage}\n`);
  return 2;
}

async function serve(): Promise<void> {
  const [{ fileURLToPath }, { buildApp }, { createDatabase }, { readVersion }] = await Promise.all([
    import('node:url'),
    import('./app.js'),
    import('./database.js'),
    import('./operations/index.js'),
  ]);

  // Fixed: the Compose files and the image health check rely on port 3000.
  const port = 3000;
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
}

const code = await runCli(process.argv.slice(2));
if (code !== 0) {
  process.exit(code);
}
