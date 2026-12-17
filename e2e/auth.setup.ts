import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminPassword, adminUsername } from './admin.js';
import {
  LINK_SPECS,
  LINK_GROUPS,
  linkKeysFile,
  linkStorageState,
  type LinkUserInfo,
} from './links.js';
import { adminStorageState, failOnLimit } from './session.js';
import { createKey, createUser, runAddress, signInAs } from './users.js';

// One API sign-in as the first user for the whole run. Every sign-in counts against the username's
// limit of ten attempts in 15 minutes, so the specs that only need a signed-in page reuse this one.
test.describe.configure({ mode: 'serial' });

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

// One user and one API key for each link spec, so that no spec signs in as the admin and each has
// a creation budget of its own (60 a minute per user, sessions and keys together). The users are
// made one after the other with the admin's password: each password check is counted and refunded
// by its success, so the admin's sign-in budget ends where it started.
test('provision one user and one key for each link spec', async ({ playwright }) => {
  test.setTimeout(120_000);
  const keys: Record<string, LinkUserInfo> = {};
  for (const spec of LINK_SPECS) {
    const specAddress = runAddress(LINK_GROUPS[spec]);
    const user = await createUser(playwright, specAddress);
    const signedIn = await signInAs(playwright, specAddress, user);
    try {
      await signedIn.storageState({ path: linkStorageState(spec) });
      keys[spec] = { username: user.username, key: await createKey(signedIn, user) };
    } finally {
      await signedIn.dispose();
    }
  }
  writeFileSync(linkKeysFile, JSON.stringify(keys), { mode: 0o600 });
});
