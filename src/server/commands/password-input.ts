import type { Readable } from 'node:stream';

/** The longest password line the command reads, in bytes. */
export const PASSWORD_LINE_LIMIT = 4096;

export type LineResult =
  { ok: true; password: string } | { ok: false; reason: 'too-long' | 'read-failed' };

/**
 * Reads one line from `input`: up to the first `\n`, without it and without a `\r` before it, or
 * to the end of the stream. A line over 4 KiB is refused. An empty line is passed on. A read
 * error is a failure: a partial line is never returned.
 */
export function readPasswordLine(input: Readable): Promise<LineResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (result: LineResult): void => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      input.pause();
      resolve(result);
    };
    const complete = (line: Buffer): void => {
      const end = line.length > 0 && line[line.length - 1] === 0x0d ? line.length - 1 : line.length;
      if (end > PASSWORD_LINE_LIMIT) finish({ ok: false, reason: 'too-long' });
      else finish({ ok: true, password: line.subarray(0, end).toString('utf8') });
    };
    const onData = (chunk: Buffer | string): void => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      chunks.push(buffer);
      size += buffer.length;
      const all = Buffer.concat(chunks);
      const newline = all.indexOf(0x0a);
      if (newline >= 0) complete(all.subarray(0, newline));
      // A line longer than the limit plus its `\r` cannot become valid: stop reading it.
      else if (size > PASSWORD_LINE_LIMIT + 1) finish({ ok: false, reason: 'too-long' });
    };
    const onEnd = (): void => complete(Buffer.concat(chunks));
    const onError = (): void => finish({ ok: false, reason: 'read-failed' });
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
    input.resume();
  });
}

/** The terminal the prompts use: raw input without echo, and an output for the prompts. */
export interface Terminal {
  input: Readable & { setRawMode(mode: boolean): unknown };
  output: { write(text: string): unknown };
}

export type HiddenResult =
  | { ok: true; password: string }
  | { ok: false; reason: 'cancelled' | 'mismatch' | 'too-long' | 'control-character' };

const END_OF_TEXT = '\u0003';

function readHidden(terminal: Terminal, prompt: string): Promise<HiddenResult> {
  return new Promise((resolve) => {
    let password = '';
    let tooLong = false;
    const { input, output } = terminal;
    const finish = (result: HiddenResult): void => {
      input.off('data', onData);
      input.off('end', onClosed);
      input.off('error', onClosed);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      resolve(result);
    };
    // The terminal went away: nothing more can be typed.
    const onClosed = (): void => finish({ ok: false, reason: 'cancelled' });
    const onData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const character of text) {
        if (character === END_OF_TEXT) {
          finish({ ok: false, reason: 'cancelled' });
          return;
        }
        if (character === '\r' || character === '\n' || character === '\u0004') {
          finish(tooLong ? { ok: false, reason: 'too-long' } : { ok: true, password });
          return;
        }
        if (character === '\u007f' || character === '\b') {
          password = [...password].slice(0, -1).join('');
        } else if (character < ' ' || character === '\u007f') {
          // Tab, an arrow key, any other control character: refuse it, do not guess.
          finish({ ok: false, reason: 'control-character' });
          return;
        } else if (Buffer.byteLength(password + character) > PASSWORD_LINE_LIMIT) {
          tooLong = true;
        } else {
          password += character;
        }
      }
    };
    output.write(prompt);
    input.setRawMode(true);
    input.on('data', onData);
    input.on('end', onClosed);
    input.on('error', onClosed);
    input.resume();
  });
}

/** Asks twice without echo. The two answers must match. */
export async function readHiddenTwice(
  terminal: Terminal,
  prompts: { first: string; second: string },
): Promise<HiddenResult> {
  const first = await readHidden(terminal, prompts.first);
  if (!first.ok) return first;
  const second = await readHidden(terminal, prompts.second);
  if (!second.ok) return second;
  return first.password === second.password ? first : { ok: false, reason: 'mismatch' };
}
