import { describe, expect, it } from 'vitest';
import { addressKey, createTrustCheck, networkKey, normaliseAddress } from './address.js';

describe('normaliseAddress', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:cb00:7107', '203.0.113.7'],
    ['2001:DB8:0:0:0:0:0:1', '2001:db8::1'],
    ['::1', '::1'],
    ['fe80::1%eth0', 'unknown'],
    ['not-an-ip', 'unknown'],
    ['', 'unknown'],
  ])('turns %s into %s', (input, expected) => {
    expect(normaliseAddress(input)).toBe(expected);
  });

  it('answers unknown for an absent address', () => {
    expect(normaliseAddress(undefined)).toBe('unknown');
  });
});

describe('addressKey', () => {
  it('is an IPv4 address itself, also when it arrives IPv4-mapped', () => {
    expect(addressKey('203.0.113.7')).toBe('203.0.113.7');
    expect(addressKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('gives two addresses of one /64 one key', () => {
    const one = addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
    expect(one).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::1')).toBe(one);
    expect(addressKey('2001:db8:1:3::1')).not.toBe(one);
  });

  it('handles a prefix of zeros and an unknown address', () => {
    expect(addressKey('::1')).toBe('::/64');
    expect(addressKey('nope')).toBe('unknown');
  });
});

describe('createTrustCheck', () => {
  const trusted = createTrustCheck(['10.213.0.2', '172.16.0.0/12', 'fc00::/7']);

  it('trusts listed addresses and ranges', () => {
    expect(trusted('10.213.0.2')).toBe(true);
    expect(trusted('172.20.1.1')).toBe(true);
    expect(trusted('fd00::5')).toBe(true);
  });

  it('refuses others, including the bridge gateway next to a single trusted address', () => {
    expect(trusted('10.213.0.1')).toBe(false);
    expect(trusted('203.0.113.7')).toBe(false);
    expect(trusted('unknown')).toBe(false);
  });

  it('compares an IPv4-mapped peer as IPv4', () => {
    expect(trusted('::ffff:10.213.0.2')).toBe(true);
    expect(createTrustCheck(['10.0.0.0/8'])('::ffff:203.0.113.7')).toBe(false);
  });

  it('trusts nothing for an empty list', () => {
    expect(createTrustCheck([])('10.0.0.1')).toBe(false);
  });
});

describe('networkKey', () => {
  it('is an IPv4 address itself, also when it arrives IPv4-mapped', () => {
    expect(networkKey('203.0.113.7')).toBe('203.0.113.7');
    expect(networkKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('gives every address of one /48 one key and another /48 another', () => {
    const one = networkKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
    expect(one).toBe('2001:db8:1::/48');
    expect(networkKey('2001:DB8:1:ffff::1')).toBe(one);
    expect(networkKey('2001:db8:2::1')).not.toBe(one);
  });

  it('handles a prefix of zeros and an unknown address', () => {
    expect(networkKey('::1')).toBe('::/48');
    expect(networkKey('nope')).toBe('unknown');
    expect(networkKey(undefined)).toBe('unknown');
  });
});
