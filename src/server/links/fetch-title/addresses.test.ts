import { describe, expect, it } from 'vitest';
import { addressForms, ipv6Bytes, isPublicAddress } from './addresses.js';

/** [first address, last address] of every refused IPv4 range of ADR 0027. */
const refusedV4: [string, string][] = [
  ['0.0.0.0', '0.255.255.255'],
  ['10.0.0.0', '10.255.255.255'],
  ['100.64.0.0', '100.127.255.255'],
  ['127.0.0.0', '127.255.255.255'],
  ['169.254.0.0', '169.254.255.255'],
  ['172.16.0.0', '172.31.255.255'],
  ['192.0.0.0', '192.0.0.255'],
  ['192.0.2.0', '192.0.2.255'],
  ['192.31.196.0', '192.31.196.255'],
  ['192.52.193.0', '192.52.193.255'],
  ['192.88.99.0', '192.88.99.255'],
  ['192.168.0.0', '192.168.255.255'],
  ['192.175.48.0', '192.175.48.255'],
  ['198.18.0.0', '198.19.255.255'],
  ['198.51.100.0', '198.51.100.255'],
  ['203.0.113.0', '203.0.113.255'],
  ['224.0.0.0', '239.255.255.255'],
  ['240.0.0.0', '255.255.255.255'],
];

/** The address just outside each end of the ranges above, which is public. */
const justOutsideV4 = [
  '1.0.0.0',
  '9.255.255.255',
  '11.0.0.0',
  '100.63.255.255',
  '100.128.0.0',
  '126.255.255.255',
  '128.0.0.0',
  '169.253.255.255',
  '169.255.0.0',
  '172.15.255.255',
  '172.32.0.0',
  '191.255.255.255',
  '192.0.1.0',
  '192.0.3.0',
  '192.31.195.255',
  '192.31.197.0',
  '192.52.192.255',
  '192.52.194.0',
  '192.88.98.255',
  '192.88.100.0',
  '192.167.255.255',
  '192.169.0.0',
  '192.175.47.255',
  '192.175.49.0',
  '198.17.255.255',
  '198.20.0.0',
  '198.51.99.255',
  '198.51.101.0',
  '203.0.112.255',
  '203.0.114.0',
  '223.255.255.255',
];

describe('isPublicAddress, IPv4', () => {
  it.each(refusedV4)('refuses both ends of %s to %s', (first, last) => {
    expect(isPublicAddress(first)).toBe(false);
    expect(isPublicAddress(last)).toBe(false);
  });

  it.each(justOutsideV4)('accepts %s, just outside a refused range', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it('accepts ordinary public addresses', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('93.184.216.34')).toBe(true);
  });

  it('refuses what is not an address', () => {
    for (const text of ['', 'example.com', '1.2.3', '256.1.1.1', 'localhost', '1.2.3.4.5']) {
      expect(isPublicAddress(text)).toBe(false);
    }
  });
});

describe('isPublicAddress, IPv6', () => {
  it('accepts global unicast addresses and strips brackets', () => {
    expect(isPublicAddress('2606:4700::1')).toBe(true);
    expect(isPublicAddress('[2606:4700::1]')).toBe(true);
    expect(isPublicAddress('2a00:1450:4001:81b::200e')).toBe(true);
    expect(isPublicAddress('2000::1')).toBe(true);
    expect(isPublicAddress('3fff:1000::1')).toBe(true);
    expect(isPublicAddress('3ffe::1')).toBe(true);
    expect(isPublicAddress('3fef::1')).toBe(true);
  });

  it('refuses the loopback, unspecified, unique-local, link-local, site-local and multicast forms', () => {
    for (const address of [
      '::',
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'febf::1',
      'fec0::1',
      'ff02::1',
      '64:ff9b:1::1',
      '100::1',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it('refuses everything outside 2000::/3, at both edges', () => {
    expect(isPublicAddress('1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')).toBe(false);
    expect(isPublicAddress('2000::')).toBe(true);
    expect(isPublicAddress('3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')).toBe(true); // last of 2000::/3
    expect(isPublicAddress('3ffe:ffff::1')).toBe(true);
    expect(isPublicAddress('4000::1')).toBe(false);
  });

  it('refuses the special ranges inside 2000::/3, at both edges', () => {
    expect(isPublicAddress('2001::')).toBe(false);
    expect(isPublicAddress('2001:1ff:ffff::1')).toBe(false); // end of 2001::/23
    expect(isPublicAddress('2001:200::1')).toBe(true);
    expect(isPublicAddress('2001:db8::')).toBe(false);
    expect(isPublicAddress('2001:db8:ffff::1')).toBe(false);
    expect(isPublicAddress('2001:db7::1')).toBe(true);
    expect(isPublicAddress('2001:db9::1')).toBe(true);
    expect(isPublicAddress('3fff::')).toBe(false);
    expect(isPublicAddress('3fff:fff:ffff::1')).toBe(false);
    expect(isPublicAddress('3fff:1000::')).toBe(true);
    expect(isPublicAddress('3ffe:ffff::')).toBe(true);
    expect(isPublicAddress('5f00::1')).toBe(false);
    expect(isPublicAddress('5f00:ffff::1')).toBe(false);
    expect(isPublicAddress('5eff::1')).toBe(false); // outside 2000::/3 anyway
  });

  it('judges IPv4-mapped addresses by the IPv4 address they carry, in every spelling', () => {
    for (const address of [
      '::ffff:10.0.0.1',
      '::ffff:a00:1',
      '0:0:0:0:0:ffff:a00:1',
      '::FFFF:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
    expect(isPublicAddress('::ffff:808:808')).toBe(true);
  });

  it('refuses IPv4-compatible addresses outright, even with a public IPv4 tail', () => {
    expect(isPublicAddress('::10.0.0.1')).toBe(false);
    expect(isPublicAddress('::8.8.8.8')).toBe(false);
    expect(isPublicAddress('::808:808')).toBe(false);
  });

  it('judges NAT64 64:ff9b::/96 by the embedded IPv4 address', () => {
    expect(isPublicAddress('64:ff9b::7f00:1')).toBe(false);
    expect(isPublicAddress('64:ff9b::127.0.0.1')).toBe(false);
    expect(isPublicAddress('64:ff9b::a9fe:a9fe')).toBe(false);
    expect(isPublicAddress('64:ff9b::808:808')).toBe(true);
  });

  it('judges 6to4 2002::/16 by the embedded IPv4 address', () => {
    expect(isPublicAddress('2002:7f00:1::')).toBe(false);
    expect(isPublicAddress('2002:a00:1::1')).toBe(false);
    expect(isPublicAddress('2002:c0a8:101::1')).toBe(false);
    expect(isPublicAddress('2002:0808:0808::')).toBe(true);
  });

  it('refuses Teredo addresses', () => {
    expect(isPublicAddress('2001:0:4136:e378:8000:63bf:3fff:fdd2')).toBe(false);
    expect(isPublicAddress('2001::1')).toBe(false);
  });

  it('refuses an address with a zone id', () => {
    expect(isPublicAddress('fe80::1%eth0')).toBe(false);
    expect(isPublicAddress('2606:4700::1%eth0')).toBe(false);
  });
});

describe('ipv6Bytes', () => {
  it('reads every spelling of one address as the same bytes', () => {
    const expected = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0x7f, 0, 0, 1];
    expect(ipv6Bytes('::ffff:127.0.0.1')).toEqual(expected);
    expect(ipv6Bytes('::ffff:7f00:1')).toEqual(expected);
    expect(ipv6Bytes('0:0:0:0:0:ffff:7f00:1')).toEqual(expected);
    expect(ipv6Bytes('0000:0000:0000:0000:0000:FFFF:7F00:0001')).toEqual(expected);
  });

  it('expands :: at the start, middle and end', () => {
    expect(ipv6Bytes('1::')?.slice(0, 2)).toEqual([0, 1]);
    expect(ipv6Bytes('1::2')).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(ipv6Bytes('::')).toEqual(Array<number>(16).fill(0));
  });

  it('answers null for text that is not IPv6', () => {
    for (const text of ['1.2.3.4', 'abc', '1:2:3', ':::', '1::2::3', 'fe80::1%x', '']) {
      expect(ipv6Bytes(text), text).toBeNull();
    }
  });
});

describe('addressForms', () => {
  it('gives an IPv4 address as it is and a mapped one as both forms', () => {
    expect(addressForms('203.0.113.7')).toEqual(['203.0.113.7']);
    expect(addressForms('::ffff:203.0.113.7')).toContain('203.0.113.7');
    expect(addressForms('::ffff:cb00:7107')).toContain('203.0.113.7');
  });

  it('gives equal IPv6 spellings the same form', () => {
    expect(addressForms('2001:DB8:0:0:0:0:0:1')).toEqual(addressForms('[2001:db8::1]'));
    expect(addressForms('64:ff9b::cb00:7107')).toContain('203.0.113.7');
    expect(addressForms('2002:cb00:7107::1')).toContain('203.0.113.7');
  });
});
