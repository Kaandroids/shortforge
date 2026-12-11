export interface CliDeps {
  /** Starts the server; resolves with the exit code. */
  serve(): Promise<number>;
  /** The usage text, from the catalogue. */
  usage: string;
  stderr: { write(text: string): unknown };
}

/** Runs the command given on the command line; resolves with the exit code. */
export async function runCli(args: string[], deps: CliDeps): Promise<number> {
  const [command, ...rest] = args;
  if ((command === undefined || command === 'serve') && rest.length === 0) {
    return await deps.serve();
  }
  deps.stderr.write(`${deps.usage}\n`);
  return 2;
}
