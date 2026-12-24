import { describe, expect, it } from 'vitest';
import { parseCheckArgs } from './release-check.js';

describe('parseCheckArgs', () => {
  it('takes the version, the image and the output folder', () => {
    expect(
      parseCheckArgs(['--version', '1.0.0', '--image', 'sha256:abc', '--out', 'results']),
    ).toEqual({ version: '1.0.0', image: 'sha256:abc', out: 'results' });
    expect(parseCheckArgs(['--', '--image', 'abc', '--version', '1.0.0-rc.1'])).toEqual({
      version: '1.0.0-rc.1',
      image: 'abc',
      out: 'release-check',
    });
  });

  it.each([
    [[]],
    [['--version', '1.0.0']],
    [['--image', 'abc']],
    [['--version', 'v1.0.0', '--image', 'abc']],
    [['--version', '1.0.0', '--image']],
    [['--version', '1.0.0', '--image', 'abc', '--keep']],
    [['--version', '1.0.0', '--version', '1.0.1', '--image', 'abc']],
  ])('answers the usage for %j', (argv) => {
    expect(parseCheckArgs(argv)).toHaveProperty('usage');
  });
});
