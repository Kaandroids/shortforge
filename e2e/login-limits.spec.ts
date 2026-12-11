import { expect, test } from '@playwright/test';

// A random address of the documentation range 2001:db8::/32, new for every run, so that neither
// another spec nor a re-run shares this counter. The stack trusts the Docker bridge (TRUST_PROXY).
const group = (): string => Math.floor(Math.random() * 0xffff).toString(16);
const address = `2001:db8:${group()}:${group()}::1`;
test.use({ extraHTTPHeaders: { 'x-forwarded-for': address } });

test('the 11th sign-in attempt from one address in 15 minutes gets 429 with Retry-After', async ({
  request,
}) => {
  for (let i = 0; i < 10; i += 1) {
    const response = await request.post('/api/v1/session', {
      data: { username: `nobody-${i}`, password: 'not-a-password' },
    });
    expect(response.status()).toBe(401);
  }
  const limited = await request.post('/api/v1/session', {
    data: { username: 'nobody-10', password: 'not-a-password' },
  });
  expect(limited.status()).toBe(429);
  expect(limited.headers()['content-type']).toContain('application/problem+json');
  expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
});
