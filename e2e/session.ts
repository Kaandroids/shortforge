import type { APIRequest, BrowserContext } from '@playwright/test';
import { adminPassword, adminUsername } from './admin.js';

type Cookies = Parameters<BrowserContext['addCookies']>[0];

const cookies = new Map<string, Promise<Cookies>>();

/**
 * The cookies of one API sign-in as the first user. A spec that needs a signed-in page for many
 * tests signs in once per worker and per address, because every sign-in counts against the
 * username's limit of ten attempts in 15 minutes.
 */
export function adminCookies(
  request: APIRequest,
  baseURL: string,
  address: string,
): Promise<Cookies> {
  const key = `${baseURL} ${address}`;
  let found = cookies.get(key);
  if (found === undefined) {
    found = (async () => {
      const context = await request.newContext({
        baseURL,
        extraHTTPHeaders: { 'X-Forwarded-For': address },
      });
      try {
        const response = await context.post('/api/v1/session', {
          data: { username: adminUsername, password: adminPassword },
        });
        if (response.status() !== 201) {
          throw new Error(`sign-in as the e2e admin answered ${response.status()}`);
        }
        return (await context.storageState()).cookies;
      } finally {
        await context.dispose();
      }
    })();
    cookies.set(key, found);
  }
  return found;
}
