// Entry of the `shortforge` command. The Node.js check comes first and everything else is
// imported afterwards, so that an unsupported Node.js version stops with this message and
// not with a syntax or import error from a dependency.
import { nodeVersionProblem } from './node-version.js';

const versionProblem = nodeVersionProblem(process.versions.node);
if (versionProblem !== undefined) {
  process.stderr.write(`${versionProblem}\n`);
  process.exit(1);
}

process.env['TZ'] = 'UTC';

/** Runs the command given on the command line; resolves with the exit code. */
async function runCli(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if ((command === undefined || command === 'serve') && rest.length === 0) {
    return await serveCommand();
  }
  const { t } = await import('./operations/index.js');
  process.stderr.write(`${t('startup.usage')}\n`);
  return 2;
}

async function serveCommand(): Promise<number> {
  const [{ fileURLToPath }, { buildApp }, { serve }] = await Promise.all([
    import('node:url'),
    import('./app.js'),
    import('./operations/index.js'),
  ]);
  return serve({
    createApp: ({ config, database, version }) =>
      buildApp({
        version,
        checkDatabase: database.check,
        webRoot: fileURLToPath(new URL('../web', import.meta.url)),
        logLevel: config.logLevel,
      }),
  });
}

const code = await runCli(process.argv.slice(2));
process.exit(code);
