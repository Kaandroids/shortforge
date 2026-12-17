// Entry of the `shortforge` command. The start-of-process work comes first and everything else
// is imported afterwards, so that an unsupported Node.js version stops with a message and not
// with a syntax or import error from a dependency.
import { prepareProcess } from './node-version.js';

prepareProcess(process);

const [
  { createCliApp, createImportDeps, createTasks },
  { installCrashHandlers, serve, t },
  { runCli },
  { hasUsers },
  { runImportYourls },
  { runMigrate },
  { runResetPassword },
] = await Promise.all([
  import('./compose.js'),
  import('./operations/index.js'),
  import('./run-cli.js'),
  import('./accounts/index.js'),
  import('./commands/import-yourls.js'),
  import('./commands/migrate.js'),
  import('./commands/reset-password.js'),
]);

installCrashHandlers(process);

const code = await runCli(process.argv.slice(2), {
  usage: t('cli.usage'),
  stdout: process.stdout,
  stderr: process.stderr,
  serve: () =>
    serve({
      hasUsers,
      createApp: createCliApp,
      tasks: createTasks,
    }),
  migrate: () => runMigrate({ env: process.env, stdout: process.stdout }),
  resetPassword: (args) =>
    runResetPassword(args, {
      env: process.env,
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
    }),
  importYourls: (args) =>
    runImportYourls(args, {
      env: process.env,
      stdout: process.stdout,
      stderr: process.stderr,
      signals: process,
      createDeps: createImportDeps,
    }),
});
process.exit(code);
