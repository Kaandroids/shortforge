import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../operations/index.js';
import { recordClick } from './record.js';

const fields = {
  country: 'DE',
  referrerHost: 'news.example.org',
  browser: 'Chrome',
  os: 'Windows',
  device: 'desktop',
} as const;

describe('recordClick field check', () => {
  const transaction = vi.fn();
  const deps = {
    db: { transaction } as unknown as Db,
    config: { siteTimezone: 'UTC' },
    now: () => new Date('2026-01-01T00:00:00Z'),
  };

  it('throws a TypeError that names the fields and no value, before any query', async () => {
    const secret = 'Acme-Tracker-u12345';
    const bad = { ...fields, browser: secret, country: 'de' } as never;
    const failure = await recordClick(deps, 1, bad).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe('click fields invalid: country, browser');
    expect((failure as Error).message).not.toContain(secret);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses a field that is missing', async () => {
    const { device: _device, ...partial } = fields;
    void _device;
    await expect(recordClick(deps, 1, partial as never)).rejects.toThrow(
      'click fields invalid: device',
    );
  });
});
