import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminPassword, adminUsername } from './admin.js';
import { adminStorageState, failOnLimit } from './session.js';

// One API sign-in as the first user for the whole run. Every sign-in counts against the username's
// limit of ten attempts in 15 minutes, so the specs that only need a signed-in page reuse this one.
const address = `2001:db8:3:${randomBytes(2).toString('hex')}::5`;

test('sign in once as the e2e admin and keep the session for the specs', async ({ request }) => {
  const response = await request.post('/api/v1/session', {
    headers: { 'X-Forwarded-For': address },
    data: { username: adminUsername, password: adminPassword },
  });
  failOnLimit(response.status());
  expect(response.status()).toBe(201);
  mkdirSync(dirname(adminStorageState), { recursive: true });
  await request.storageState({ path: adminStorageState });
});
