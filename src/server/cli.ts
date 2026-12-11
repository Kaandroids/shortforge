// Entry of the `shortforge` command. The start-of-process work comes first and everything else
// is imported afterwards, so that an unsupported Node.js version stops with a message and not
// with a syntax or import error from a dependency.
import { prepareProcess } from './node-version.js';

prepareProcess(process);

const [{ fileURLToPath }, { buildApp }, { serve, t }, { runCli }] = await Promise.all([
  import('node:url'),
  import('./app.js'),
  import('./operations/index.js'),
  import('./run-cli.js'),
]);

const code = await runCli(process.argv.slice(2), {
  usage: t('startup.usage'),
  stderr: process.stderr,
  serve: () =>
    serve({
      createApp: ({ config, logger, database, version }) =>
        buildApp({
          config,
          version,
          logger,
          database,
          webRoot: fileURLToPath(new URL('../web', import.meta.url)),
        }),
    }),
});
process.exit(code);
