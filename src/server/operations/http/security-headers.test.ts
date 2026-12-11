import { describe, expect, it } from 'vitest';
import { applyResponseHeaders, securityHeaders } from './security-headers.js';

const http = { publicUrl: 'http://localhost:3000' };
const https = { publicUrl: 'https://links.example.com' };
const base =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; object-src 'none'";

describe('securityHeaders', () => {
  it('sends the baseline policy, nosniff and the referrer policy', () => {
    expect(securityHeaders(http, '/nope')).toEqual({
      'Content-Security-Policy': base,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
  });

  it.each([
    '/admin',
    '/admin/',
    '/admin/links/x?y=1',
    '/admin/color-scheme.js',
    '/%61dmin/x',
    '/admin/%zz',
  ])('adds frame-ancestors for %s', (url) => {
    expect(securityHeaders(http, url)['Content-Security-Policy']).toBe(
      `${base}; frame-ancestors 'none'`,
    );
  });

  it.each(['/', '/administrator', '/api/v1/x', '/healthz', '/x/admin'])(
    'adds no frame-ancestors for %s',
    (url) => {
      expect(securityHeaders(http, url)['Content-Security-Policy']).toBe(base);
    },
  );

  it('adds frame-ancestors for a path that cannot be decoded', () => {
    expect(securityHeaders(http, '/%zz')['Content-Security-Policy']).toContain('frame-ancestors');
  });

  it('sends HSTS only for an https PUBLIC_URL, without includeSubDomains or preload', () => {
    expect(securityHeaders(http, '/')).not.toHaveProperty('Strict-Transport-Security');
    expect(securityHeaders(https, '/')['Strict-Transport-Security']).toBe('max-age=31536000');
  });
});

describe('applyResponseHeaders', () => {
  it('sets the request id and every security header', () => {
    const set: Record<string, string> = {};
    applyResponseHeaders(https, { id: 'rid', url: '/' }, { header: (n, v) => void (set[n] = v) });
    expect(Object.keys(set).sort()).toEqual(
      [
        'Content-Security-Policy',
        'Referrer-Policy',
        'Strict-Transport-Security',
        'X-Content-Type-Options',
        'X-Request-Id',
      ].sort(),
    );
    expect(set['X-Request-Id']).toBe('rid');
  });
});
