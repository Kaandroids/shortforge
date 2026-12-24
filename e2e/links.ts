import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page, type PlaywrightWorkerArgs } from '@playwright/test';
import { baseURL, runAddress } from './users.js';

type Playwright = PlaywrightWorkerArgs['playwright'];

/** One user and one API key per spec file that creates links: each has a creation budget of its own. */
export const LINK_SPECS = [
  'links-list',
  'links-dialogs',
  'links-detail',
  'links-quick',
  'links-counters',
  'redirect',
  'public-stats',
  'link-stats',
] as const;
export type LinkSpec = (typeof LINK_SPECS)[number];

/** The address group of each spec file, for `runAddress`. */
export const LINK_GROUPS: Record<LinkSpec, number> = {
  'links-list': 8,
  'links-dialogs': 9,
  'links-detail': 10,
  'links-quick': 11,
  'links-counters': 12,
  redirect: 13,
  'public-stats': 14,
  'link-stats': 15,
};

/** The signed-in state of a link spec's user, written by the `auth` project. */
export function linkStorageState(spec: LinkSpec): string {
  return `test-results/.auth/${spec}.json`;
}

/** The keys of the link users, written by the `auth` project. */
export const linkKeysFile = 'test-results/.auth/links-keys.json';

export interface LinkUserInfo {
  username: string;
  key: string;
}

export function linkUser(spec: LinkSpec): LinkUserInfo {
  const all = JSON.parse(readFileSync(linkKeysFile, 'utf8')) as Record<string, LinkUserInfo>;
  const found = all[spec];
  if (found === undefined) throw new Error(`no link user for ${spec}`);
  return found;
}

/** A fresh token for one test, carried in the keyword, URL and title of its links. */
export function token(): string {
  return `e2e-${randomBytes(4).toString('hex')}`;
}

export interface SeedLink {
  url: string;
  keyword?: string;
  title?: string;
}

export interface SeededLink {
  id: number;
  keyword: string;
  url: string;
  title: string | null;
  shortUrl: string;
}

/**
 * A signed-in API context for one spec's user, with its key: for seeding and for the checks that
 * read the API. Dispose it after use.
 */
export async function keyContext(playwright: Playwright, spec: LinkSpec, address: string) {
  return playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'X-Forwarded-For': address,
      Authorization: `Bearer ${linkUser(spec).key}`,
    },
  });
}

/**
 * Creates the links through the API with the spec's key, one after the other. A 429 (the creation
 * limit of 60 a minute) waits for `Retry-After` and tries again.
 */
export async function seedLinks(
  playwright: Playwright,
  spec: LinkSpec,
  address: string,
  links: readonly SeedLink[],
): Promise<SeededLink[]> {
  const context = await keyContext(playwright, spec, address);
  const created: SeededLink[] = [];
  try {
    for (const link of links) {
      for (let attempt = 0; ; attempt += 1) {
        const response = await context.post('/api/v1/links', { data: link });
        if (response.status() === 429 && attempt < 5) {
          const wait = Number(response.headers()['retry-after'] ?? '5');
          await new Promise((resolve) => setTimeout(resolve, (wait + 1) * 1000));
          continue;
        }
        expect([200, 201]).toContain(response.status());
        created.push((await response.json()) as SeededLink);
        break;
      }
    }
  } finally {
    await context.dispose();
  }
  return created;
}

/** The address group of a spec, as a fresh address for this run. */
export function addressOf(spec: LinkSpec): string {
  return runAddress(LINK_GROUPS[spec]);
}

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export async function expectNoViolations(page: Page): Promise<void> {
  // A dialog can open under the pointer, and a hover transition would start late: the pointer
  // moves off the page first. A dialog fades in: its colours are measured only once every
  // transition has ended.
  await page.mouse.move(0, 0);
  await page.evaluate(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await page.evaluate(
    `Promise.allSettled(document.getAnimations()
      .filter((a) => a.effect.getComputedTiming().iterations !== Infinity)
      .map((a) => a.finished)).then(() => true)`,
  );
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
}

/** The query string of the page's address, as the list writes it. */
export function searchOf(page: Page): string {
  return new URL(page.url()).search;
}
