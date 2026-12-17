import { expect, test } from '@playwright/test';
import { addressOf, seedLinks, token, type SeededLink } from './links.js';
import { clickCountOf, expectClickCount, visitor } from './redirect.js';
import { runAddress } from './users.js';

// The user of this file seeds its links once. Every test reads only the links with its own token.
const SPEC = 'redirect';
const address = addressOf(SPEC);
test.describe.configure({ mode: 'default' });

const id = token();
let plain: SeededLink;
let euro: SeededLink;
let cjk: SeededLink;

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  [plain, euro, cjk] = (await seedLinks(playwright, SPEC, address, [
    { keyword: `${id}-plain`, url: `https://redirect-${id}.example.test/page?a=1` },
    { keyword: `${id}-euro`, url: `https://redirect-${id}.example.test/€uro` },
    { keyword: `${id}-cjk`, url: 'https://例え.テスト/' },
  ])) as [SeededLink, SeededLink, SeededLink];
});

test('a short link answers 302 with the redirect headers, HEAD the same, and only GET counts', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(13));
  try {
    const get = await client.get(`/${plain.keyword}`, { maxRedirects: 0 });
    expect(get.status()).toBe(302);
    expect(get.headers()['location']).toBe(`https://redirect-${id}.example.test/page?a=1`);
    expect(get.headers()['cache-control']).toBe('private, no-store');
    expect(get.headers()['x-robots-tag']).toBe('noindex');
    expect(get.headers()['set-cookie']).toBeUndefined();
    expect(await get.text()).toBe('');

    const head = await client.head(`/${plain.keyword}`, { maxRedirects: 0 });
    expect(head.status()).toBe(302);
    for (const name of ['location', 'cache-control', 'x-robots-tag']) {
      expect(head.headers()[name], name).toBe(get.headers()[name]);
    }

    // One GET was counted; the HEAD, sent after it, was not.
    await expectClickCount(playwright, SPEC, address, plain.id, 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await clickCountOf(playwright, SPEC, address, plain.id)).toBe(1);
  } finally {
    await client.dispose();
  }
});

test('a trailing slash and a query string redirect like the plain path, and an unknown keyword is a 404', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(13));
  try {
    for (const path of [`/${euro.keyword}/`, `/${euro.keyword}?x=1`]) {
      const response = await client.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(302);
    }
    const missing = await client.get(`/${id}-missing`, { maxRedirects: 0 });
    expect(missing.status()).toBe(404);
    expect(missing.headers()['content-type']).toMatch(/^text\/html/);
    expect(missing.headers()['cache-control']).toBe('no-store');
    expect(await missing.text()).not.toContain(`${id}-missing`);
    await expectClickCount(playwright, SPEC, address, euro.id, 2);
  } finally {
    await client.dispose();
  }
});

test('Location is the ASCII form of the URL: a euro sign in the path and a CJK host', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(13));
  try {
    const withEuro = await client.get(`/${euro.keyword}`, { maxRedirects: 0 });
    expect(withEuro.headers()['location']).toBe(`https://redirect-${id}.example.test/%E2%82%ACuro`);
    const withCjk = await client.get(`/${cjk.keyword}`, { maxRedirects: 0 });
    expect(withCjk.headers()['location']).toBe('https://xn--r8jz45g.xn--zckzah/');
  } finally {
    await client.dispose();
  }
});

test('one address is counted at most 10 times a minute on one link, and still redirected', async ({
  playwright,
}) => {
  const [capped] = await seedLinks(playwright, SPEC, address, [
    { keyword: `${id}-cap`, url: `https://redirect-${id}.example.test/cap` },
  ]);
  if (capped === undefined) throw new Error('the seeded link is missing');
  const client = await visitor(playwright, runAddress(13));
  try {
    for (let n = 0; n < 12; n += 1) {
      const response = await client.get(`/${capped.keyword}`, { maxRedirects: 0 });
      expect(response.status()).toBe(302);
    }
    await expectClickCount(playwright, SPEC, address, capped.id, 10);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await clickCountOf(playwright, SPEC, address, capped.id)).toBe(10);
  } finally {
    await client.dispose();
  }
});

test('robots.txt and the favicon are served at the root, with or without a query string', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(14));
  try {
    for (const path of ['/robots.txt', '/robots.txt?x=1']) {
      const response = await client.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
      expect(await response.text()).toBe(
        'User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n',
      );
    }
    for (const path of ['/favicon.ico', '/favicon.ico?v=2']) {
      const response = await client.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()['content-type']).toMatch(/^image\//);
      expect(response.headers()['cache-control']).toBe('public, max-age=86400');
      expect((await response.body()).length).toBeGreaterThan(100);
    }
  } finally {
    await client.dispose();
  }
});

test('the root goes to the admin app and reserved paths get the 404 page', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(14));
  try {
    const root = await client.get('/', { maxRedirects: 0 });
    expect(root.status()).toBe(302);
    expect(root.headers()['location']).toMatch(/^\/admin$|^https?:\/\//);
    for (const path of ['/Admin', '/API/x', '/assets/x', '/healthz/x', '/.env']) {
      const response = await client.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(404);
      expect(response.headers()['content-type'], path).toMatch(/^text\/html/);
      expect(response.headers()['cache-control'], path).toBe('no-store');
    }
  } finally {
    await client.dispose();
  }
});

test('a browser opening the root lands in the admin app and finds the favicon', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin(\/|$)/);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /favicon\.ico$/);
});

test('the + page opens in a browser with no session and reaches the public statistics route', async ({
  browser,
}) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    const response = await page.goto(`/${plain.keyword}+`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['cache-control']).toBe('no-store');
    expect(response?.headers()['x-robots-tag']).toBe('noindex');
    expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    await expect(
      page.getByRole('heading', { level: 1, name: 'Public statistics page' }),
    ).toBeVisible();
    await expect(page.getByText(plain.keyword, { exact: true })).toBeVisible();
    // No sign-in screen and no redirect into the admin app.
    expect(new URL(page.url()).pathname).toBe(`/${plain.keyword}+`);
    expect(await context.cookies()).toEqual([]);
  } finally {
    await context.close();
  }
});

test('a missing keyword with + and the + of a reserved word give the 404 page', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(14));
  try {
    const missing = await client.get(`/${id}-missing`);
    for (const path of [`/${id}-missing+`, `/${plain.keyword}+all`, '/admin+']) {
      const response = await client.get(path);
      expect(response.status(), path).toBe(404);
      expect(await response.text(), path).toBe(await missing.text());
    }
  } finally {
    await client.dispose();
  }
});

test('a prefix path redirects to the quick-shorten form with the whole target and creates nothing', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(14));
  try {
    const target = `https://prefix-${id}.example.test/x?a=1&b=2`;
    const response = await client.get(`/${target}`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    const location = new URL(response.headers()['location'] ?? '');
    expect(location.pathname).toBe('/admin/new');
    expect(location.searchParams.get('url')).toBe(target);
    expect(response.headers()['cache-control']).toBe('private, no-store');
    expect(response.headers()['x-robots-tag']).toBe('noindex');
    const mailto = await client.get('/mailto:a@b.c', { maxRedirects: 0 });
    expect(mailto.status()).toBe(404);
  } finally {
    await client.dispose();
  }
});
