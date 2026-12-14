import { describe, expect, it, vi } from 'vitest';
import { createOwnAddresses } from './own-host.js';

describe('createOwnAddresses', () => {
  it('resolves the host once and keeps the answer for five minutes', async () => {
    let time = 1_000;
    const resolve = vi.fn(() => Promise.resolve(['203.0.113.7', '2001:db8::1']));
    const own = createOwnAddresses('https://sho.rt', { resolve, now: () => time });
    expect(await own()).toEqual(['203.0.113.7', '2001:db8::1']);
    time += 299_999;
    expect(await own()).toEqual(['203.0.113.7', '2001:db8::1']);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith('sho.rt');
    time += 2;
    await own();
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('answers [] for a failed or empty resolution and tries again at the next call', async () => {
    const resolve = vi
      .fn<(host: string) => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['198.51.100.9']);
    const own = createOwnAddresses('https://sho.rt:8443', { resolve });
    expect(await own()).toEqual([]);
    expect(await own()).toEqual([]);
    expect(await own()).toEqual(['198.51.100.9']);
    expect(await own()).toEqual(['198.51.100.9']);
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it('shares one resolution between concurrent calls', async () => {
    const resolve = vi.fn(() => Promise.resolve(['198.51.100.9']));
    const own = createOwnAddresses('https://sho.rt', { resolve });
    await Promise.all([own(), own(), own()]);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('takes an IP-literal host as its own address without resolving', async () => {
    const resolve = vi.fn(() => Promise.resolve(['1.2.3.4']));
    expect(await createOwnAddresses('http://203.0.113.7:3000', { resolve })()).toEqual([
      '203.0.113.7',
    ]);
    expect(await createOwnAddresses('http://[2001:db8::1]:3000', { resolve })()).toEqual([
      '2001:db8::1',
    ]);
    expect(resolve).not.toHaveBeenCalled();
  });
});
