// Entry of the `shortforge` command. The start-of-process work comes first and everything else
// is imported afterwards, so that an unsupported Node.js version stops with a message and not
// with a syntax or import error from a dependency.
import { prepareProcess } from './node-version.js';

prepareProcess(process);

const [
  { fileURLToPath },
  { createAccounts, prepareDummyHash },
  { buildApp },
  { serve, t },
  { runCli },
] = await Promise.all([
  import('node:url'),
  import('./accounts/index.js'),
  import('./app.js'),
  import('./operations/index.js'),
  import('./run-cli.js'),
]);

const code = await runCli(process.argv.slice(2), {
  usage: t('startup.usage'),
  stderr: process.stderr,
  serve: () =>
    serve({
      createApp: async ({ config, logger, database, version }) => {
        const accounts = createAccounts({ db: database.db, config });
        // The first unknown-user sign-in must cost the same as any other: wait for the dummy hash.
        await prepareDummyHash();
        return buildApp({
          config,
          version,
          logger,
          database,
          authenticate: accounts.authenticate,
          features: [accounts.feature],
          webRoot: fileURLToPath(new URL('../web', import.meta.url)),
        });
      },
    }),
});
process.exit(code);
