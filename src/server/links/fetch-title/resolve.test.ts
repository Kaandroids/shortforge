import { describe, expect, it, vi } from 'vitest';
import { createResolveHost } from './resolve.js';

function fake(v4: () => Promise<string[]>, v6: () => Promise<string[]>) {
  const cancel = vi.fn();
  const resolver = { resolve4: vi.fn(v4), resolve6: vi.fn(v6), cancel };
  return { resolver, cancel, resolve: createResolveHost(() => resolver) };
}

const code = (name: string): Error => Object.assign(new Error(name), { code: name });

describe('createResolveHost', () => {
  it('asks for A and AAAA together and joins the answers', async () => {
    const { resolver, resolve } = fake(
      () => Promise.resolve(['93.184.216.34']),
      () => Promise.resolve(['2606:2800::1']),
    );
    expect(await resolve('example.com')).toEqual(['93.184.216.34', '2606:2800::1']);
    expect(resolver.resolve4).toHaveBeenCalledWith('example.com');
    expect(resolver.resolve6).toHaveBeenCalledWith('example.com');
  });

  it('takes ENODATA and ENOTFOUND of one family as no records for it', async () => {
    const one = fake(
      () => Promise.resolve(['93.184.216.34']),
      () => Promise.reject(code('ENODATA')),
    );
    expect(await one.resolve('example.com')).toEqual(['93.184.216.34']);
    const other = fake(
      () => Promise.reject(code('ENOTFOUND')),
      () => Promise.resolve(['2606:2800::1']),
    );
    expect(await other.resolve('example.com')).toEqual(['2606:2800::1']);
  });

  it('answers no records when both families are missing', async () => {
    const { resolve } = fake(
      () => Promise.reject(code('ENODATA')),
      () => Promise.reject(code('ENOTFOUND')),
    );
    expect(await resolve('nothing.invalid')).toEqual([]);
  });

  it('rejects when a family fails for another reason and nothing was found', async () => {
    const { resolve } = fake(
      () => Promise.reject(code('ETIMEOUT')),
      () => Promise.reject(code('ENODATA')),
    );
    await expect(resolve('example.com')).rejects.toThrow();
  });

  it('keeps the records of one family when the other fails for another reason', async () => {
    const { resolve } = fake(
      () => Promise.resolve(['93.184.216.34']),
      () => Promise.reject(code('ETIMEOUT')),
    );
    expect(await resolve('example.com')).toEqual(['93.184.216.34']);
  });

  it('cancels the queries when the signal aborts', () => {
    const controller = new AbortController();
    const pending = new Promise<string[]>(() => undefined);
    const { cancel, resolve } = fake(
      () => pending,
      () => pending,
    );
    void resolve('slow.example', controller.signal);
    expect(cancel).not.toHaveBeenCalled();
    controller.abort();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('does not query when the signal has already aborted', async () => {
    const { resolver, resolve } = fake(
      () => Promise.resolve([]),
      () => Promise.resolve([]),
    );
    await expect(resolve('x.example', AbortSignal.abort())).rejects.toThrow('aborted');
    expect(resolver.resolve4).not.toHaveBeenCalled();
  });
});
