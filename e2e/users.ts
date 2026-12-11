import { randomBytes } from 'node:crypto';
import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from '@playwright/test';
import { adminPassword } from './admin.js';
import { adminStorageState } from './session.js';

type Playwright = PlaywrightWorkerArgs['playwright'];

export const baseURL = process.env['E2E_BASE_URL'] ?? 'http://localhost:3000';
/** The browser sends this `Origin` on its own; a script that calls the API must send it too. */
const origin = new URL(baseURL).origin;

/** A fresh address of the documentation range 2001:db8::/32 for one spec file and run. */
export function runAddress(group: number): string {
  return `2001:db8:${group}:${randomBytes(2).toString('hex')}::1`;
}

/** A new user name that sorts among the first. */
export function freshUsername(prefix = 'e2e'): string {
  return `${prefix}-${randomBytes(4).toString('hex')}`;
}

function context(
  playwright: Playwright,
  address: string,
  storageState?: string,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    // The test runner's own `use` options reach new contexts too: say explicitly that a context
    // without a stored session starts without cookies, or a sign-in would end the admin's session.
    storageState: storageState ?? { cookies: [], origins: [] },
    extraHTTPHeaders: { 'X-Forwarded-For': address, Origin: origin },
  });
}

export interface TestUser {
  username: string;
  password: string;
}

/** Creates a user through the API as the e2e admin, whose session the `auth` project keeps. */
export async function createUser(playwright: Playwright, address: string): Promise<TestUser> {
  const user = { username: freshUsername(), password: `pw-${randomBytes(9).toString('hex')}` };
  const admin = await context(playwright, address, adminStorageState);
  try {
    const response = await admin.post('/api/v1/users', {
      data: { ...user, currentPassword: adminPassword },
    });
    expect(response.status()).toBe(201);
  } finally {
    await admin.dispose();
  }
  return user;
}

/** A context signed in as the user, with a session of its own. Dispose it after use. */
export async function signInAs(
  playwright: Playwright,
  address: string,
  user: TestUser,
): Promise<APIRequestContext> {
  const signedIn = await context(playwright, address);
  const response = await signedIn.post('/api/v1/session', { data: user });
  expect(response.status()).toBe(201);
  return signedIn;
}

/** The status of `GET /me` for a context, or for a key when one is given. */
export async function meStatus(
  playwright: Playwright,
  address: string,
  credential: { context: APIRequestContext } | { key: string },
): Promise<number> {
  if ('context' in credential) return (await credential.context.get('/api/v1/me')).status();
  const bearer = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'X-Forwarded-For': address, Authorization: `Bearer ${credential.key}` },
  });
  try {
    return (await bearer.get('/api/v1/me')).status();
  } finally {
    await bearer.dispose();
  }
}

/** Creates an API key for the user through their own session; returns the key. */
export async function createKey(signedIn: APIRequestContext, user: TestUser): Promise<string> {
  const response = await signedIn.post('/api/v1/me/api-keys', {
    data: { name: 'e2e', currentPassword: user.password },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { key: string }).key;
}
