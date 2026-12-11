import { describe, expect, it, vi } from 'vitest';

describe('getLogger', () => {
  it('throws before setLogger and returns the logger after it', async () => {
    vi.resetModules();
    const { createLogger, getLogger, setLogger } = await import('./logger.js');
    expect(() => getLogger()).toThrow('before setLogger');
    const logger = createLogger('fatal');
    setLogger(logger);
    expect(getLogger()).toBe(logger);
  });
});
