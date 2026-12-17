import { writeFileSync } from 'node:fs';
import { isIP } from 'node:net';

/** A network and the country it belongs to, for example `{ cidr: '81.2.69.0/24', country: 'GB' }`. */
export interface FixtureNetwork {
  cidr: string;
  country: string;
}

/** The networks of the fixture country file used by the tests. */
export const FIXTURE_NETWORKS: readonly FixtureNetwork[] = [
  { cidr: '81.2.69.0/24', country: 'GB' },
  { cidr: '2001:218::/32', country: 'JP' },
  { cidr: '216.160.83.0/24', country: 'US' },
];

/** Addresses inside the fixture networks, for tests. */
export const FIXTURE_ADDRESSES = {
  gb: '81.2.69.160',
  jp: '2001:218:1::1',
  us: '216.160.83.56',
} as const;

type Record = { node: number } | { data: number } | undefined;
type Node = [Record, Record];

function bitsOf(cidr: string): number[] {
  const [address = '', lengthText = ''] = cidr.split('/');
  const family = isIP(address);
  const length = Number(lengthText);
  const bytes: number[] = [];
  if (family === 4) {
    bytes.push(...address.split('.').map(Number));
  } else if (family === 6) {
    const [head = '', tail] = address.split('::');
    const first = head === '' ? [] : head.split(':');
    const last = tail === undefined || tail === '' ? [] : tail.split(':');
    const groups = [...first, ...Array<string>(8 - first.length - last.length).fill('0'), ...last];
    for (const group of groups) {
      const value = Number.parseInt(group, 16);
      bytes.push(value >> 8, value & 255);
    }
  } else {
    throw new Error(`not an address: ${address}`);
  }
  const bits = bytes.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1));
  // An IPv4 network lives under ::/96 of the IPv6 tree.
  return [...(family === 4 ? Array<number>(96).fill(0) : []), ...bits.slice(0, length)].slice(
    0,
    (family === 4 ? 96 : 0) + length,
  );
}

const text = (value: string): number[] => {
  const bytes = [...Buffer.from(value, 'utf8')];
  if (bytes.length > 28) throw new Error('fixture strings are short');
  return [0x40 | bytes.length, ...bytes];
};

function uint(type: 5 | 6 | 9, value: number): number[] {
  const bytes: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return type === 9 ? [bytes.length, 2, ...bytes] : [(type << 5) | bytes.length, ...bytes];
}

/**
 * Writes a minimal MMDB country file: an IPv6 search tree with 24-bit records (IPv4 under
 * `::/96`; networks must not overlap), one `{ country: { iso_code } }` map per country, and the metadata section. It is
 * checked by reading it back with the real `maxmind` reader (mmdb.test.ts).
 */
export function writeCountryFixture(
  path: string,
  networks: readonly FixtureNetwork[] = FIXTURE_NETWORKS,
): void {
  const data: number[] = [];
  const offsets = new Map<string, number>();
  for (const { country } of networks) {
    if (offsets.has(country)) continue;
    offsets.set(country, data.length);
    data.push(0xe1, ...text('country'), 0xe1, ...text('iso_code'), ...text(country));
  }
  const nodes: Node[] = [[undefined, undefined]];
  for (const { cidr, country } of networks) {
    const bits = bitsOf(cidr);
    let current = 0;
    bits.forEach((bit, index) => {
      const node = nodes[current] as Node;
      if (index === bits.length - 1) {
        node[bit] = { data: offsets.get(country) as number };
        return;
      }
      let next = node[bit];
      if (next === undefined || !('node' in next)) {
        nodes.push([undefined, undefined]);
        next = { node: nodes.length - 1 };
        node[bit] = next;
      }
      current = next.node;
    });
  }
  const count = nodes.length;
  const tree: number[] = [];
  const value = (record: Record): number => {
    if (record === undefined) return count;
    return 'node' in record ? record.node : count + 16 + record.data;
  };
  for (const [left, right] of nodes) {
    for (const record of [value(left), value(right)]) {
      tree.push((record >> 16) & 255, (record >> 8) & 255, record & 255);
    }
  }
  const metadata = [
    0xe9,
    ...text('node_count'),
    ...uint(6, count),
    ...text('record_size'),
    ...uint(5, 24),
    ...text('ip_version'),
    ...uint(5, 6),
    ...text('database_type'),
    ...text('Fixture-Country'),
    ...text('languages'),
    0x00,
    0x04,
    ...text('binary_format_major_version'),
    ...uint(5, 2),
    ...text('binary_format_minor_version'),
    ...uint(5, 0),
    ...text('build_epoch'),
    ...uint(9, 1_700_000_000),
    ...text('description'),
    0xe0,
  ];
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from(tree),
      Buffer.alloc(16),
      Buffer.from(data),
      Buffer.from('ABCDEF4D61784D696E642E636F6D', 'hex'),
      Buffer.from(metadata),
    ]),
  );
}
