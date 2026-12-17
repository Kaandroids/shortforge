import type { Readable } from 'node:stream';
import { ProblemError } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import { findUserByUsername, resetPassword } from '../accounts/index.js';
import { printable } from '../importer/index.js';
import { withCommandContext, type CommandContextOptions } from './context.js';
import { readHiddenTwice, readPasswordLine } from './password-input.js';

export interface ResetArgs {
  username: string;
  passwordStdin: boolean;
}

/** Exactly one username and at most `--password-stdin`; anything else is a usage error. */
export function parseResetArgs(args: readonly string[]): ResetArgs | null {
  let passwordStdin = false;
  const names: string[] = [];
  for (const argument of args) {
    if (argument === '--password-stdin') {
      if (passwordStdin) return null;
      passwordStdin = true;
    } else if (argument.startsWith('-')) {
      return null;
    } else {
      names.push(argument);
    }
  }
  const [username] = names;
  return names.length === 1 && username !== undefined ? { username, passwordStdin } : null;
}

export interface ResetIo extends CommandContextOptions {
  stdin: Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

type Password = { password: string } | { code: number; message: string };

async function askPassword(args: ResetArgs, io: ResetIo): Promise<Password> {
  if (args.passwordStdin) {
    if (io.stdin.isTTY === true) return { code: 2, message: t('commands.stdinIsTerminal') };
    const line = await readPasswordLine(io.stdin);
    if (!line.ok) {
      const message =
        line.reason === 'too-long' ? t('commands.passwordTooLong') : t('commands.readFailed');
      return { code: 1, message };
    }
    return { password: line.password };
  }
  const setRawMode = io.stdin.setRawMode?.bind(io.stdin);
  if (io.stdin.isTTY !== true || setRawMode === undefined) {
    return { code: 2, message: t('commands.noTerminal') };
  }
  const answer = await readHiddenTwice(
    { input: Object.assign(io.stdin, { setRawMode }), output: io.stderr },
    { first: t('commands.newPassword'), second: t('commands.repeatPassword') },
  );
  if (answer.ok) return { password: answer.password };
  const message = {
    cancelled: t('commands.cancelled'),
    mismatch: t('commands.mismatch'),
    'too-long': t('commands.passwordTooLong'),
    'control-character': t('commands.controlCharacter'),
  }[answer.reason];
  return { code: 1, message };
}

/** `shortforge user:reset-password USERNAME [--password-stdin]`. */
export async function runResetPassword(args: readonly string[], io: ResetIo): Promise<number> {
  const parsed = parseResetArgs(args);
  if (parsed === null) {
    io.stderr.write(`${t('commands.resetUsage')}\n`);
    return 2;
  }
  const unknownUser = (): number => {
    io.stderr.write(`${t('commands.unknownUser', { username: printable(parsed.username, 64) })}\n`);
    return 1;
  };
  return withCommandContext(io, async (context) => {
    if ((await findUserByUsername(context.database.db, parsed.username)) === undefined) {
      return unknownUser();
    }
    const answer = await askPassword(parsed, io);
    if (!('password' in answer)) {
      io.stderr.write(`${answer.message}\n`);
      return answer.code;
    }
    try {
      await resetPassword(context.database.db, parsed.username, answer.password);
    } catch (err) {
      if (err instanceof ProblemError && err.slug === 'validation') {
        io.stderr.write(`${err.errors?.[0]?.message ?? err.detail}\n`);
        return 1;
      }
      if (err instanceof ProblemError && err.slug === 'not-found') return unknownUser();
      throw err;
    }
    io.stdout.write(`${t('commands.passwordChanged')}\n`);
    return 0;
  });
}
