import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from '@playwright/test';
import { keyContext, type LinkSpec } from './links.js';
import { baseURL } from './users.js';

type Playwright = PlaywrightWorkerArgs['playwright'];

/** A visitor: no cookie and no key, with a client address of its own. Dispose it after use. */
export function visitor(playwright: Playwright, address: string): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'X-Forwarded-For': address },
  });
}

/** The click count of a link, read through the spec user's key. */
export async function clickCountOf(
  playwright: Playwright,
  spec: LinkSpec,
  address: string,
  id: number,
): Promise<number> {
  const api = await keyContext(playwright, spec, address);
  try {
    const response = await api.get(`/api/v1/links/${id}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { clickCount: number }).clickCount;
  } finally {
    await api.dispose();
  }
}

/** Waits until the link's click count equals `count`: clicks are written after the response. */
export async function expectClickCount(
  playwright: Playwright,
  spec: LinkSpec,
  address: string,
  id: number,
  count: number,
): Promise<void> {
  await expect
    .poll(() => clickCountOf(playwright, spec, address, id), { timeout: 20_000 })
    .toBe(count);
}
