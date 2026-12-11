import { BlockList, isIP } from 'node:net';

const unknown = 'unknown';
const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/** The address in one form: IPv4-mapped IPv6 as IPv4, other IPv6 lowercased and compressed. */
export function normaliseAddress(ip: string | undefined): string {
  if (ip === undefined || ip.includes('%')) return unknown;
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6) return unknown;
  let compressed: string;
  try {
    compressed = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return unknown;
  }
  const match = mapped.exec(compressed);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    const high = Number.parseInt(match[1], 16);
    const low = Number.parseInt(match[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return compressed;
}

function expandV6(address: string): number[] {
  const [head = '', tail] = address.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? 0 : 8 - first.length - last.length;
  return [...first, ...Array<string>(fill).fill('0'), ...last].map((group) =>
    Number.parseInt(group, 16),
  );
}

/** What rate limits count by: an IPv4 address itself, an IPv6 address by its /64. */
export function addressKey(ip: string | undefined): string {
  const address = normaliseAddress(ip);
  if (address === unknown || isIP(address) === 4) return address;
  const prefix = expandV6(address)
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':');
  return `${new URL(`http://[${prefix}::]`).hostname.slice(1, -1)}/64`;
}

/** A check that a peer address is one of the `TRUST_PROXY` entries (addresses or CIDR ranges). */
export function createTrustCheck(trustProxy: readonly string[]): (peer: string) => boolean {
  const list = new BlockList();
  for (const entry of trustProxy) {
    const [address = '', prefix] = entry.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, Number(prefix), family);
  }
  return (peer) => {
    const address = normaliseAddress(peer);
    const family = isIP(address);
    return family === 0 ? false : list.check(address, family === 6 ? 'ipv6' : 'ipv4');
  };
}

/** What the network limits count by: an IPv4 address itself, an IPv6 address by its /48. */
export function networkKey(ip: string | undefined): string {
  const address = normaliseAddress(ip);
  if (address === unknown || isIP(address) === 4) return address;
  const prefix = expandV6(address)
    .slice(0, 3)
    .map((group) => group.toString(16))
    .join(':');
  return `${new URL(`http://[${prefix}::]`).hostname.slice(1, -1)}/48`;
}
