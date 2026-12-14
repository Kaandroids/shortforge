import { Resolver } from 'node:dns/promises';

/** Resolves a host name to its A and AAAA records; rejects when no record can be read. */
export type ResolveHost = (host: string, signal?: AbortSignal) => Promise<string[]>;

const missing = new Set(['ENODATA', 'ENOTFOUND']);

interface ResolverLike {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
  cancel(): void;
}

/**
 * A resolver built on `dns.promises.Resolver`: the system's name servers, a 1-second timeout and
 * 2 tries, A and AAAA together, and no host file. `ENODATA` and `ENOTFOUND` of one family give no
 * records for it. When `signal` aborts, the queries are cancelled.
 */
export function createResolveHost(
  make: () => ResolverLike = () => new Resolver({ timeout: 1000, tries: 2 }),
): ResolveHost {
  return async (host, signal) => {
    const resolver = make();
    const cancel = (): void => {
      resolver.cancel();
    };
    if (signal?.aborted === true) throw new Error('aborted');
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
      const addresses: string[] = [];
      let failed = false;
      for (const answer of [v4, v6]) {
        if (answer.status === 'fulfilled') addresses.push(...answer.value);
        else {
          const code = (answer.reason as { code?: unknown } | null)?.code;
          if (typeof code !== 'string' || !missing.has(code)) failed = true;
        }
      }
      if (failed && addresses.length === 0) throw new Error('resolution failed');
      return addresses;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}

export const resolveHost: ResolveHost = createResolveHost();
