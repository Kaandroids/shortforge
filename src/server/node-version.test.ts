import { describe, expect, it } from 'vitest';
import { nodeVersionProblem, prepareProcess } from './node-version.js';

// The version is passed in, so these run on every Node.js version, CI's Node.js 22 included.
describe('nodeVersionProblem', () => {
  it.each(['22.0.0', '22.20.7'])('accepts %s', (version) => {
    expect(nodeVersionProblem(version)).toBeUndefined();
  });

  it.each(['20.18.0', '21.7.3', '23.0.0', '24.22.0', '220.0.0'])('refuses %s', (version) => {
    expect(nodeVersionProblem(version)).toBe(
      `Shortforge needs Node.js 22; this is Node.js ${version}.`,
    );
  });
});

describe('prepareProcess', () => {
  function fakeProcess(version: string) {
    const stderr: string[] = [];
    const exits: number[] = [];
    const proc = {
      versions: { node: version },
      env: {} as Record<string, string | undefined>,
      stderr: { write: (text: string) => stderr.push(text) },
      exit: (code: number) => exits.push(code),
    };
    return { proc, stderr, exits };
  }

  it('sets TZ to UTC on a supported version', () => {
    const { proc, stderr, exits } = fakeProcess('22.5.0');
    prepareProcess(proc);
    expect(proc.env['TZ']).toBe('UTC');
    expect(stderr).toEqual([]);
    expect(exits).toEqual([]);
  });

  it('prints the message and exits 1 on another version, leaving TZ alone', () => {
    const { proc, stderr, exits } = fakeProcess('20.18.0');
    prepareProcess(proc);
    expect(stderr).toEqual(['Shortforge needs Node.js 22; this is Node.js 20.18.0.\n']);
    expect(exits).toEqual([1]);
    expect(proc.env['TZ']).toBeUndefined();
  });
});
