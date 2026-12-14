import { BlockList, isIP } from 'node:net';

// The address policy of ADR 0027: default deny.

const special = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  special.addSubnet(network, prefix, 'ipv4');
}

/** The text of an address without the brackets of an IPv6 literal. */
export function stripBrackets(address: string): string {
  return address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
}

/**
 * The 16 bytes of an IPv6 address in text form: `::` expanded, a dotted IPv4 tail accepted.
 * `null` for anything that is not an IPv6 address (a zone id included).
 */
export function ipv6Bytes(text: string): number[] | null {
  if (text.includes('%') || isIP(text) !== 6) return null;
  let head = text.toLowerCase();
  let tail: number[] = [];
  const lastColon = head.lastIndexOf(':');
  const dotted = head.slice(lastColon + 1);
  if (dotted.includes('.')) {
    tail = dotted.split('.').map(Number);
    head = `${head.slice(0, lastColon + 1)}0:0`;
  }
  const halves = head.split('::');
  const groups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
  const left = groups(halves[0] ?? '');
  const right = halves.length === 2 ? groups(halves[1] ?? '') : [];
  const fill = 8 - left.length - right.length;
  if (halves.length > 2 || fill < 0 || (halves.length === 1 && fill !== 0)) return null;
  const words = [...left, ...Array<number>(halves.length === 2 ? fill : 0).fill(0), ...right];
  const bytes = words.flatMap((word) => [word >> 8, word & 255]);
  if (tail.length === 4) bytes.splice(12, 4, ...tail);
  return bytes.length === 16 ? bytes : null;
}

/** The IPv4 address that an IPv6 address carries as IPv4-mapped, NAT64 or 6to4, or `null`. */
function embeddedIPv4(bytes: number[]): string | null {
  const zero = (from: number, to: number): boolean => bytes.slice(from, to).every((b) => b === 0);
  const dotted = (at: number): string => bytes.slice(at, at + 4).join('.');
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return dotted(12);
  if (
    bytes[0] === 0 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    zero(4, 12)
  ) {
    return dotted(12);
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return dotted(2);
  return null;
}

function isPublicIPv6(bytes: number[]): boolean {
  const embedded = embeddedIPv4(bytes);
  if (embedded !== null) return !special.check(embedded, 'ipv4');
  const [b0 = 0, b1 = 0, b2 = 0] = bytes;
  if ((b0 & 0xe0) !== 0x20) return false; // outside 2000::/3 (also IPv4-compatible and ::1)
  if (b0 === 0x20 && b1 === 0x01) {
    if ((b2 & 0xfe) === 0) return false; // 2001::/23, Teredo included
    if (b2 === 0x0d && bytes[3] === 0xb8) return false; // 2001:db8::/32
  }
  if (b0 === 0x3f && b1 === 0xff && (b2 & 0xf0) === 0) return false; // 3fff::/20
  if (b0 === 0x5f && b1 === 0x00) return false; // 5f00::/16
  return true;
}

/**
 * Whether an address may be connected to. Anything that is not an IP address, an IPv6 address
 * with a zone id, and every special-purpose range is refused; an IPv6 address is public only
 * inside the global unicast range. Embedded IPv4 addresses are judged as IPv4.
 */
export function isPublicAddress(address: string): boolean {
  const text = stripBrackets(address);
  const family = isIP(text);
  if (family === 4) return !special.check(text, 'ipv4');
  if (family !== 6) return false;
  const bytes = ipv6Bytes(text);
  return bytes !== null && isPublicIPv6(bytes);
}

/**
 * The spellings under which an address can reach a host: itself and, for an IPv6 address that
 * carries one, its embedded IPv4 address. Two addresses that share a form are the same machine.
 */
export function addressForms(address: string): string[] {
  const text = stripBrackets(address);
  if (isIP(text) === 4) return [text];
  const bytes = ipv6Bytes(text);
  if (bytes === null) return [text.toLowerCase()];
  const words: string[] = [];
  for (let i = 0; i < 16; i += 2)
    words.push((((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)).toString(16));
  const embedded = embeddedIPv4(bytes);
  return embedded === null ? [words.join(':')] : [words.join(':'), embedded];
}
