// Entry of the `shortforge` command. The start-of-process work comes first and everything else
// is imported afterwards, so that an unsupported Node.js version stops with a message and not
// with a syntax or import error from a dependency.
import { prepareProcess } from './node-version.js';

prepareProcess(process);

const [{ createCliApp, createTasks }, { serve, t }, { runCli }, { hasUsers }] = await Promise.all([
  import('./compose.js'),
  import('./operations/index.js'),
  import('./run-cli.js'),
  import('./accounts/index.js'),
]);

const code = await runCli(process.argv.slice(2), {
  usage: t('startup.usage'),
  stderr: process.stderr,
  serve: () =>
    serve({
      hasUsers,
      createApp: createCliApp,
      tasks: createTasks,
    }),
});
process.exit(code);
