export interface CliDeps {
  /** Starts the server; resolves with the exit code. */
  serve(): Promise<number>;
  /** Applies the pending migrations and prints their tags. */
  migrate(): Promise<number>;
  resetPassword(args: readonly string[]): Promise<number>;
  /** Receives everything after the command name, unchanged. */
  importYourls(args: readonly string[]): Promise<number>;
  /** The usage text, from the catalogue. */
  usage: string;
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

/** Runs the command given on the command line; resolves with the exit code. */
export async function runCli(args: readonly string[], deps: CliDeps): Promise<number> {
  const [command, ...rest] = args;
  if (command === undefined || command === 'serve') {
    if (rest.length === 0) return await deps.serve();
  } else if (command === 'migrate') {
    if (rest.length === 0) return await deps.migrate();
  } else if (command === 'user:reset-password') {
    return await deps.resetPassword(rest);
  } else if (command === 'import-yourls') {
    return await deps.importYourls(rest);
  } else if (command === 'help' || command === '--help' || command === '-h') {
    if (rest.length === 0) {
      deps.stdout.write(`${deps.usage}\n`);
      return 0;
    }
  }
  deps.stderr.write(`${deps.usage}\n`);
  return 2;
}
