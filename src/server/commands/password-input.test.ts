import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  PASSWORD_LINE_LIMIT,
  readHiddenTwice,
  readPasswordLine,
  type Terminal,
} from './password-input.js';

function lineFrom(...chunks: (string | Buffer)[]) {
  const input = new PassThrough();
  const result = readPasswordLine(input);
  for (const chunk of chunks) input.write(chunk);
  input.end();
  return result;
}

describe('readPasswordLine', () => {
  it.each([
    ['a line end', 'correct horse\n', 'correct horse'],
    ['a carriage return and line end', 'correct horse\r\n', 'correct horse'],
    ['no line end', 'correct horse', 'correct horse'],
    ['more lines after the first', 'first line\nsecond line\n', 'first line'],
    ['an empty line', '\n', ''],
    ['an empty input', '', ''],
  ])('reads one line with %s', async (_name, input, expected) => {
    expect(await lineFrom(input)).toEqual({ ok: true, password: expected });
  });

  it('keeps spaces and joins a line split over chunks, multi-byte characters included', async () => {
    const bytes = Buffer.from('pässwörd with spaces \u{1f511}\n');
    const result = await lineFrom(bytes.subarray(0, 3), bytes.subarray(3));
    expect(result).toEqual({ ok: true, password: 'pässwörd with spaces \u{1f511}' });
  });

  it('accepts 4 KiB and refuses one byte more', async () => {
    const ok = 'a'.repeat(PASSWORD_LINE_LIMIT);
    expect(await lineFrom(`${ok}\r\n`)).toEqual({ ok: true, password: ok });
    expect(await lineFrom(`${ok}\n`)).toEqual({ ok: true, password: ok });
    expect(await lineFrom(`${ok}a\n`)).toEqual({ ok: false, reason: 'too-long' });
    expect(await lineFrom(`${ok}a\r\n`)).toEqual({ ok: false, reason: 'too-long' });
  });

  it('fails on a read error and never returns the part read before it', async () => {
    const input = new PassThrough();
    const result = readPasswordLine(input);
    input.write('part-of-a-password');
    input.destroy(new Error('read failed'));
    expect(await result).toEqual({ ok: false, reason: 'read-failed' });
  });

  it('does not complete before the stream ends when there is no line end', async () => {
    const input = new PassThrough();
    let settled = false;
    void readPasswordLine(input).then(() => (settled = true));
    input.write('no-line-end');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    input.end();
  });

  it('refuses a long line without reading all of it', async () => {
    expect(await lineFrom('a'.repeat(PASSWORD_LINE_LIMIT * 4))).toEqual({
      ok: false,
      reason: 'too-long',
    });
  });
});

function terminal(keys: string[][]) {
  const input = Object.assign(new PassThrough(), {
    rawMode: [] as boolean[],
    setRawMode(mode: boolean) {
      this.rawMode.push(mode);
    },
  });
  const written: string[] = [];
  // Each prompt gets the next list of key presses, sent once the prompt is written.
  const queue = [...keys];
  const output = {
    write: (text: string) => {
      written.push(text);
      if (text.endsWith(': ')) {
        const next = queue.shift() ?? [];
        setImmediate(() => {
          for (const key of next) input.write(key);
        });
      }
    },
  };
  const term: Terminal = { input, output };
  return { term, input, written };
}

const prompts = { first: 'New password: ', second: 'Repeat the new password: ' };

describe('readHiddenTwice', () => {
  it('asks twice, ends each answer at Enter, echoes nothing and restores the terminal', async () => {
    const t = terminal([
      ['s3cret-pass-word', '\r'],
      ['s3cret-pass-word', '\n'],
    ]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({
      ok: true,
      password: 's3cret-pass-word',
    });
    expect(t.written).toEqual(['New password: ', '\n', 'Repeat the new password: ', '\n']);
    expect(t.written.join('')).not.toContain('s3cret');
    expect(t.input.rawMode).toEqual([true, false, true, false]);
  });

  it('takes a pasted answer in one chunk and applies Backspace', async () => {
    const t = terminal([['abcx\u007f\u007fdef\r'], ['abdef\r']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({ ok: true, password: 'abdef' });
  });

  it.each([
    ['an arrow key', '\u001b[A'],
    ['Tab', '\t'],
    ['Ctrl-A', '\u0001'],
  ])('refuses %s instead of dropping it, and restores the terminal', async (_name, key) => {
    const t = terminal([['ab', key, 'c\r']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({
      ok: false,
      reason: 'control-character',
    });
    expect(t.input.rawMode).toEqual([true, false]);
  });

  it.each(['end', 'error'])(
    'settles cancelled when the terminal emits %s, with raw mode off',
    async (event) => {
      const t = terminal([[]]);
      const result = readHiddenTwice(t.term, prompts);
      setImmediate(() => t.input.emit(event, new Error('gone')));
      expect(await result).toEqual({ ok: false, reason: 'cancelled' });
      expect(t.input.rawMode).toEqual([true, false]);
    },
  );

  it('answers a mismatch when the two answers differ', async () => {
    const t = terminal([['first-answer\r'], ['other-answer\r']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('cancels on Ctrl-C at the first prompt, without asking again, and restores the terminal', async () => {
    const t = terminal([['abc', '\u0003']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({ ok: false, reason: 'cancelled' });
    expect(t.written).toEqual(['New password: ', '\n']);
    expect(t.input.rawMode).toEqual([true, false]);
  });

  it('cancels on Ctrl-C at the second prompt', async () => {
    const t = terminal([['abc\r'], ['\u0003']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('refuses an answer longer than 4 KiB', async () => {
    const t = terminal([['a'.repeat(PASSWORD_LINE_LIMIT + 1), '\r']]);
    expect(await readHiddenTwice(t.term, prompts)).toEqual({ ok: false, reason: 'too-long' });
  });
});
