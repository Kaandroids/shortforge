import { describe, expect, it } from 'vitest';
import { nodeVersionProblem } from './node-version.js';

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
