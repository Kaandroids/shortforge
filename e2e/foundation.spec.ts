import { expect, test } from '@playwright/test';

// The image migrates the database at startup, so a healthy answer proves that the migrations
// folder is in the image and was applied.
test('the health check reports the version, the database and the client address', async ({
  request,
}) => {
  const response = await request.get('/healthz');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  const body = (await response.json()) as Record<string, unknown>;
  expect(body).toMatchObject({ status: 'ok', database: 'ok' });
  expect(body['version']).toEqual(expect.stringMatching(/^\d+\.\d+\.\d+/));
  expect(typeof body['clientAddress']).toBe('string');
  expect(body['clientAddress']).not.toBe('unknown');
  expect(body['viaTrustedProxy']).toBe(false);
});

test('the admin sign-in page loads under the security policy, without a violation', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  const response = await page.goto('/admin/login');
  const headers = response?.headers() ?? {};
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-request-id']).toBeTruthy();
  await expect(page.getByRole('heading', { name: 'Shortforge' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('an unknown public path shows the 404 page, with the request id in the header only', async ({
  page,
}) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  // The page is the same for every miss, so it holds nothing of the request, not even its id.
  expect(response?.headers()['x-request-id']).toBeTruthy();
  await expect(page.locator('code')).toHaveCount(0);
});

test('an unknown API path answers Problem Details with the same request id', async ({
  request,
}) => {
  const response = await request.get('/api/v1/no-such-path');
  expect(response.status()).toBe(404);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  const body = (await response.json()) as { requestId: string };
  expect(body.requestId).toBe(response.headers()['x-request-id']);
});

test('the OpenAPI document is public and lists the API', async ({ request }) => {
  const response = await request.get('/api/v1/openapi.json');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/json');
  expect(response.headers()['x-ratelimit-limit']).toBeUndefined();
  const body = (await response.json()) as {
    openapi: string;
    info: { version: string };
    paths: Record<string, unknown>;
    components: { schemas: Record<string, unknown> };
  };
  expect(body.openapi).toBe('3.1.0');
  expect(body.info.version).toEqual(expect.stringMatching(/^\d+\.\d+\.\d+/));
  expect(Object.keys(body.paths)).toContain('/openapi.json');
  expect(body.components.schemas['Problem']).toBeDefined();
});
