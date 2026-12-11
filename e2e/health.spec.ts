import { expect, test } from '@playwright/test';

// The image migrates the database at startup, so a healthy answer proves that the migrations
// folder is in the image and was applied.
test('the health check reports the database as ok', async ({ request }) => {
  const response = await request.get('/healthz');
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ status: 'ok', database: 'ok' });
});
