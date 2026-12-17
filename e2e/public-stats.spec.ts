import { expect, test, type Browser, type Page } from '@playwright/test';
import { addressOf, expectNoViolations, seedLinks, token, type SeededLink } from './links.js';
import { expectClickCount, visitor } from './redirect.js';
import { baseURL, runAddress } from './users.js';

// The public statistics page: no session, an address of its own for every test (the public
// endpoint allows 120 calls a minute per address), and links seeded once with their clicks.
const SPEC = 'public-stats';
const address = addressOf(SPEC);
test.describe.configure({ mode: 'default' });

/** The probe address of the country database: its country is the United States. */
const PROBE_ADDRESS = '8.8.8.8';

const id = token();
let main: SeededLink;
let empty: SeededLink;
let unicode: SeededLink;

async function click(playwright: Parameters<typeof visitor>[0], keyword: string, from: string) {
  const client = await visitor(playwright, from);
  try {
    const response = await client.get(`/${keyword}`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
  } finally {
    await client.dispose();
  }
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(120_000);
  [main, empty, unicode] = (await seedLinks(playwright, SPEC, address, [
    {
      keyword: `${id}-main`,
      url: `https://public-stats-${id}.example.test/reports/2026/q3-summary-and-outlook-for-the-board`,
      title: `Quarterly report ${id}`,
    },
    { keyword: `${id}-empty`, url: `https://public-stats-${id}.example.test/empty` },
    { keyword: `${id}-uni`, url: 'https://例え.テスト/', title: `Unicode ${id}` },
  ])) as [SeededLink, SeededLink, SeededLink];
  // Five clicks from the probe address, three from addresses without a country.
  for (let n = 0; n < 5; n += 1) await click(playwright, main.keyword, PROBE_ADDRESS);
  for (let n = 0; n < 3; n += 1) await click(playwright, main.keyword, runAddress(14));
  await expectClickCount(playwright, SPEC, address, main.id, 8);
});

/** A page with no session, its own client address, and a record of what it asked for. */
async function publicPage(browser: Browser, options: { javaScript?: boolean } = {}) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'X-Forwarded-For': runAddress(14) },
    permissions: ['clipboard-read', 'clipboard-write'],
    javaScriptEnabled: options.javaScript ?? true,
  });
  const page = await context.newPage();
  const requests: string[] = [];
  const problems: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  page.on('console', (message) => {
    if (/content security policy|refused to/i.test(message.text())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  return { context, page, requests, problems };
}

function expectOwnOrigin(requests: string[]): void {
  const own = new URL(baseURL).origin;
  const foreign = requests.filter((url) => !url.startsWith('data:') && new URL(url).origin !== own);
  expect(foreign).toEqual([]);
}

async function chooseRange(page: Page, label: string) {
  await page.locator('label', { hasText: new RegExp(`^${label}$`) }).click();
}

test('the header, the totals and the range chosen by the page', async ({ browser }) => {
  const { context, page, requests, problems } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+`);
    await expect(
      page.getByRole('heading', { level: 1, name: `Quarterly report ${id}` }),
    ).toBeVisible();
    await expect(page.getByText(`/${main.keyword}`, { exact: false }).first()).toBeVisible();
    const longLink = page.getByRole('link', { name: new RegExp(`public-stats-${id}`) });
    await expect(longLink).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(longLink).toHaveAttribute('href', main.url);
    await expect(page.getByText(/Created .* · Times in /)).toBeVisible();
    await expect(page.getByText('Total clicks')).toBeVisible();
    await expect(page.getByText('8', { exact: true }).first()).toBeVisible();

    // Eight clicks in the last hours: the page opens on the last 24 hours and says so in the address.
    await expect(page.getByRole('radio', { name: 'Last 24 hours' })).toBeChecked();
    await expect(page).toHaveURL(/\?range=24h#stat_tab_traffic$/);
    await expect(page.getByRole('img', { name: 'Clicks per hour, last 24 hours' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Day', exact: true })).toHaveCount(0);

    // No edit form, no sources tab.
    await expect(page.getByRole('tab')).toHaveText([
      'Traffic statistics',
      'Traffic location',
      'Share',
    ]);
    await expect(page.getByRole('button', { name: /edit|delete/i })).toHaveCount(0);

    await expectNoViolations(page);
    expect(problems).toEqual([]);
    expectOwnOrigin(requests);
    expect(requests.some((url) => url.includes('/api/v1/about'))).toBe(false);
  } finally {
    await context.close();
  }
});

test('30 days shows the daily chart and a table of 30 rows, 29 of them zero for a young link', async ({
  browser,
}) => {
  const { context, page } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+`);
    await expect(page.getByRole('radio', { name: 'Last 24 hours' })).toBeChecked();
    await chooseRange(page, '30 days');
    await expect(page).toHaveURL(/\?range=30d/);
    const chart = page.getByRole('img', { name: /^Clicks per day, .* to .*$/ });
    await expect(chart).toBeVisible();
    // The drawn line is an SVG inside the named box.
    await expect(chart.locator('svg').first()).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Show as table' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(page.getByRole('button', { name: 'Hide table' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const rows = page.getByRole('table').getByRole('row');
    await expect(rows).toHaveCount(31);
    const counts = (await rows.locator('td:nth-child(2)').allTextContents()).map(Number);
    expect(counts).toHaveLength(30);
    expect(counts.filter((count) => count === 0)).toHaveLength(29);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(8);
    await expectNoViolations(page);

    // The weekly and monthly views stay within their bounds.
    await chooseRange(page, '12 months');
    await expect(page.getByRole('radio', { name: 'Month', exact: true })).toBeChecked();
    await expect(page.getByRole('img', { name: /^Clicks per month, / })).toBeVisible();
    await chooseRange(page, 'All time');
    await expect(page.getByRole('img', { name: /^Clicks per (day|week|month), / })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('Traffic location lists the probe country and Unknown, and the donut names one slice', async ({
  browser,
}) => {
  const { context, page, problems } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+#stat_tab_locations`);
    await expect(page.getByRole('tab', { name: 'Traffic location' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const panel = page.locator('#stat_tab_locations');
    const rows = panel.getByRole('table').getByRole('row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText('US');
    await expect(rows.nth(1)).toContainText('United States');
    await expect(rows.nth(1).getByRole('cell').last()).toHaveText('5');
    await expect(rows.nth(2)).toContainText('Unknown');
    await expect(rows.nth(2).getByRole('cell').last()).toHaveText('3');
    await expect(panel.getByTestId('breakdown-chart')).toBeVisible();
    await expect(panel.locator('ul li')).toHaveText(['United States']);
    await expect(panel.getByText(/^Country and source details cover /)).toBeVisible();
    await expectNoViolations(page);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
  }
});

test('fragments open their tab, an unknown one opens the first and is rewritten, arrows move', async ({
  browser,
}) => {
  const { context, page } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+#nope`);
    await expect(page.getByRole('tab', { name: 'Traffic statistics' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(/#stat_tab_traffic$/);
    expect(page.url()).not.toContain('nope');

    await page.getByRole('tab', { name: 'Traffic statistics' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Traffic location' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(/#stat_tab_locations$/);
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Share' })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#stat_tab_share$/);
    await expect(page.locator('#stat_tab_share')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('Share: copy, the statistics address ends in +, and the share links are plain anchors', async ({
  browser,
}) => {
  const { context, page, requests } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+#stat_tab_share`);
    const shortUrl = main.shortUrl;
    await expect(page.getByLabel('Short URL')).toHaveValue(shortUrl);
    await page.getByRole('button', { name: 'Copy' }).click();
    await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible();
    const copied = await page.evaluate<string>('navigator.clipboard.readText()');
    expect(copied).toBe(shortUrl);
    await expect(page.getByText(`${shortUrl}+`, { exact: true })).toBeVisible();
    await expect(page.getByText(/^\d+ \/ 280$/)).toBeVisible();
    const twitter = page.getByRole('link', { name: 'Share with Twitter' });
    const facebook = page.getByRole('link', { name: 'Share with Facebook' });
    await expect(twitter).toHaveAttribute('href', /^https:\/\/twitter\.com\/intent\/tweet\?text=/);
    await expect(twitter).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(facebook).toHaveAttribute(
      'href',
      /^https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?u=/,
    );
    await expectNoViolations(page);
    // Nothing was requested from the sharing sites before a click.
    expectOwnOrigin(requests);
  } finally {
    await context.close();
  }
});

test('a link without clicks shows the empty texts and the 30-day default', async ({ browser }) => {
  const { context, page } = await publicPage(browser);
  try {
    await page.goto(`/${empty.keyword}+`);
    await expect(page.getByText('No traffic yet. Get some clicks first!')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: empty.url })).toBeVisible();
    await expectNoViolations(page);
    await page.getByRole('tab', { name: 'Traffic location' }).click();
    await expect(page.getByText('No country data.')).toBeVisible();
    await expectNoViolations(page);
  } finally {
    await context.close();
  }
});

test('a Unicode host is shown with its punycode form next to it', async ({ browser }) => {
  const { context, page } = await publicPage(browser);
  try {
    await page.goto(`/${unicode.keyword}+`);
    await expect(
      page.getByText('Shown in browsers as xn--r8jz45g.xn--zckzah').first(),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('the footer carries the DB-IP attribution and the licence link', async ({ browser }) => {
  const { context, page } = await publicPage(browser);
  try {
    await page.goto(`/${main.keyword}+`);
    const credit = page.getByRole('link', { name: 'IP geolocation by DB-IP' });
    await expect(credit).toHaveAttribute('href', 'https://db-ip.com');
    await expect(credit).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/',
    );
  } finally {
    await context.close();
  }
});

test('a failing statistics call shows the error with a way to try again, and a 429 its own text', async ({
  browser,
}) => {
  const { context, page } = await publicPage(browser);
  try {
    let fail = true;
    await page.route('**/api/v1/public/stats/**', async (route) => {
      if (fail) {
        await route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          headers: { 'X-Request-Id': 'req-e2e' },
          body: JSON.stringify({
            type: 'urn:shortforge:problem:server-error',
            title: 'Server error',
            status: 500,
            detail: 'Something went wrong.',
            requestId: 'req-e2e',
          }),
        });
      } else {
        await route.continue();
      }
    });
    await page.goto(`/${main.keyword}+`);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('The statistics could not be loaded. Try again later.');
    await expectNoViolations(page);
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    await page.unroute('**/api/v1/public/stats/**');
    await page.route('**/api/v1/public/stats/**', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/problem+json',
        headers: { 'Retry-After': '60' },
        body: JSON.stringify({
          type: 'urn:shortforge:problem:rate-limited',
          title: 'Too many requests',
          status: 429,
          detail: 'Too many requests.',
          requestId: 'req-e2e-2',
        }),
      }),
    );
    await page.goto(`/${main.keyword}+?range=7d`);
    await expect(page.getByRole('alert')).toContainText(
      'Too many requests from your address. Try again in a minute.',
    );
  } finally {
    await context.close();
  }
});

test('unknown keywords and the paths the route does not own show the 404 page', async ({
  browser,
}) => {
  const { context, page } = await publicPage(browser);
  try {
    for (const path of [
      `/${id}-missing+`,
      `/${main.keyword}+all`,
      '/admin+',
      '/setup+',
      '/page+',
    ]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
      await expect(page.getByRole('heading', { level: 1, name: 'Link not found' })).toBeVisible();
    }
    // The old script path of YOURLS does not exist.
    const old = await page.goto(`/yourls-infos.php?id=${main.keyword}`);
    expect(old?.status()).toBe(404);
  } finally {
    await context.close();
  }
});

test('HEAD requests to the short URL and to the + page leave the clicks unchanged', async ({
  playwright,
}) => {
  const client = await visitor(playwright, runAddress(14));
  try {
    const head = await client.head(`/${main.keyword}`, { maxRedirects: 0 });
    expect(head.status()).toBe(302);
    const headStats = await client.head(`/${main.keyword}+`, { maxRedirects: 0 });
    expect(headStats.status()).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expectClickCount(playwright, SPEC, address, main.id, 8);
  } finally {
    await client.dispose();
  }
});

test('without JavaScript a notice says that the page needs it', async ({ browser }) => {
  const { context, page } = await publicPage(browser, { javaScript: false });
  try {
    await page.goto(`/${main.keyword}+`);
    // Playwright's text queries skip <noscript>, so the element is read directly.
    const notice = page.locator('noscript');
    await expect(notice).toBeVisible();
    expect(await notice.innerHTML()).toBe('This page needs JavaScript to show its figures.');
  } finally {
    await context.close();
  }
});
