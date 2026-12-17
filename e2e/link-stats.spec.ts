import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  addressOf,
  expectNoViolations,
  keyContext,
  linkStorageState,
  seedLinks,
  token,
  type SeededLink,
} from './links.js';
import { expectClickCount, visitor } from './redirect.js';
import { createUser, runAddress } from './users.js';

// The statistics panel of the link detail page. Links are seeded once, with their clicks made
// through the redirect: three from a referring page and two direct on the main link, two direct on
// another and none on the empty one. The CI stack's site time zone is UTC, and the browser runs in
// New York, so a figure drawn in the browser's zone shows.
const SPEC = 'link-stats';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
  timezoneId: 'America/New_York',
});
test.describe.configure({ mode: 'default' });

const id = token();
let main: SeededLink;
let empty: SeededLink;
let direct: SeededLink;

async function click(playwright: Parameters<typeof visitor>[0], keyword: string, referer?: string) {
  // One address for each click: the cap per address and link does not apply.
  const client = await visitor(playwright, runAddress(15));
  try {
    const response = await client.get(`/${keyword}`, {
      maxRedirects: 0,
      ...(referer === undefined ? {} : { headers: { Referer: referer } }),
    });
    expect(response.status()).toBe(302);
  } finally {
    await client.dispose();
  }
}

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(120_000);
  [main, empty, direct] = (await seedLinks(playwright, SPEC, address, [
    {
      keyword: `${id}-main`,
      url: `https://link-stats-${id}.example.test/reports`,
      title: `Quarterly report ${id}`,
    },
    { keyword: `${id}-empty`, url: `https://link-stats-${id}.example.test/empty` },
    { keyword: `${id}-direct`, url: `https://link-stats-${id}.example.test/direct` },
  ])) as [SeededLink, SeededLink, SeededLink];
  for (let n = 0; n < 3; n += 1) {
    await click(playwright, main.keyword, 'https://news.example.test/a');
  }
  for (let n = 0; n < 2; n += 1) await click(playwright, main.keyword);
  for (let n = 0; n < 2; n += 1) await click(playwright, direct.keyword);
  await expectClickCount(playwright, SPEC, address, main.id, 5);
  await expectClickCount(playwright, SPEC, address, direct.id, 2);
});

const panel = (page: Page) => page.locator('#stats');

async function openLink(page: Page, link: SeededLink, hash = '') {
  await page.goto(`/admin/links/${link.id}${hash}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(panel(page).getByRole('tab', { selected: true })).toBeVisible();
}

test('from the list, Stats opens the panel on 30 days by day; range and granularity move the address and the data', async ({
  page,
}) => {
  await page.goto(`/admin/?q=${id}-main`);
  await page.getByRole('link', { name: `Stats of ${main.keyword}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/links/${main.id}#stats$`));
  await expect(panel(page).getByRole('tab', { name: 'Traffic statistics' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(panel(page).getByRole('radio', { name: '30 days' })).toBeChecked();
  await expect(panel(page).getByRole('radio', { name: 'Day', exact: true })).toBeChecked();
  await expect(panel(page).getByRole('img', { name: /^Clicks per day, / })).toBeVisible();
  await expect(panel(page).getByText('Total clicks')).toBeVisible();
  await expect(panel(page).getByText('Per day since creation')).toBeVisible();
  // `#stats` is the page's own anchor and stays.
  await expect(page).toHaveURL(/#stats$/);

  await panel(page)
    .locator('label', { hasText: /^12 months$/ })
    .click();
  await expect(page).toHaveURL(/\?range=12m#stats$/);
  await expect(panel(page).getByRole('radio', { name: 'Month', exact: true })).toBeChecked();
  await expect(panel(page).getByRole('img', { name: /^Clicks per month, / })).toBeVisible();

  await panel(page)
    .locator('label', { hasText: /^30 days$/ })
    .click();
  await panel(page)
    .locator('label', { hasText: /^Week$/ })
    .click();
  await expect(page).toHaveURL(/\?range=30d&granularity=week#stats$/);
  await expect(panel(page).getByRole('img', { name: /^Clicks per week, / })).toBeVisible();
  await expectNoViolations(page);
});

test('the table has one row per day, the best day is highlighted, and every figure is in the site time zone', async ({
  page,
  playwright,
}) => {
  await openLink(page, main, '#stat_tab_traffic');
  await expect(panel(page).getByText('Times in UTC')).toBeVisible();
  await panel(page).getByRole('button', { name: 'Show as table' }).click();
  const rows = panel(page).getByRole('table').getByRole('row');
  await expect(rows).toHaveCount(31);
  const best = rows.filter({ hasText: /best day / });
  await expect(best).toHaveCount(1);
  await expect(best.getByRole('cell').last()).toHaveText('5');
  const counts = (await rows.locator('td:nth-child(2)').allTextContents()).map(Number);
  expect(counts.reduce((sum, count) => sum + count, 0)).toBe(5);

  // The creation day of the summary is the UTC day, not New York's.
  const api = await keyContext(playwright, SPEC, address);
  const figures = (await (await api.get(`/api/v1/links/${main.id}/stats`)).json()) as {
    last24Hours: { hour: string }[];
    link: { createdAt: string };
  };
  await api.dispose();
  const utcDay = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(figures.link.createdAt));
  await expect(panel(page).getByText(utcDay).first()).toBeVisible();

  // The hourly chart names its hours in UTC.
  await panel(page)
    .locator('label', { hasText: /^Last 24 hours$/ })
    .click();
  const hour = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(iso));
  const first = figures.last24Hours[0]?.hour ?? '';
  const last = figures.last24Hours[23]?.hour ?? '';
  await expect(panel(page).getByText(`${hour(first)} to ${hour(last)}, UTC.`)).toBeVisible();
});

test('a custom range over the bounds shows the server message under From and draws no chart', async ({
  page,
}) => {
  await openLink(page, main, '#stat_tab_traffic');
  await panel(page)
    .locator('label', { hasText: /^Custom$/ })
    .click();
  await panel(page).getByLabel('From').fill('2020-01-01');
  await panel(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(
    /\?from=2020-01-01&to=\d{4}-\d{2}-\d{2}&granularity=day#stat_tab_traffic$/,
  );
  await expect(
    panel(page)
      .getByText(/^Choose a later start date or a coarser granularity/)
      .first(),
  ).toBeVisible();
  await expect(panel(page).getByLabel('From')).toHaveAttribute('aria-invalid', 'true');
  await expect(panel(page).getByRole('alert')).toContainText('The range was not drawn.');
  await expect(panel(page).getByTestId('clicks-chart')).toHaveCount(0);
  await expectNoViolations(page);

  // A coarser granularity brings the chart back.
  await panel(page)
    .locator('label', { hasText: /^Month$/ })
    .click();
  await expect(panel(page).getByRole('img', { name: /^Clicks per month, / })).toBeVisible();
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
});

test('Traffic sources lists the referring host and Direct; a link with direct clicks only shows its direct figure', async ({
  page,
}) => {
  await openLink(page, main, '#stat_tab_sources');
  const hosts = panel(page).getByRole('table', { name: /^Referred clicks by host/ });
  await expect(hosts.getByRole('row')).toHaveCount(2);
  await expect(hosts.getByRole('row').nth(1)).toContainText('news.example.test');
  await expect(hosts.getByRole('row').nth(1).getByRole('cell').last()).toHaveText('3');
  const kinds = panel(page).getByRole('table', { name: /^Direct and referred clicks/ });
  await expect(kinds.getByRole('row').nth(1)).toContainText('Direct');
  await expect(kinds.getByRole('row').nth(1).getByRole('cell').last()).toHaveText('2');
  await expect(kinds.getByRole('row').nth(2).getByRole('cell').last()).toHaveText('3');
  await expectNoViolations(page);

  await openLink(page, direct, '#stat_tab_sources');
  const only = panel(page).getByRole('table', { name: /^Direct and referred clicks/ });
  await expect(only.getByRole('row').nth(1).getByRole('cell').last()).toHaveText('2');
  await expect(only.getByRole('row').nth(2).getByRole('cell').last()).toHaveText('0');
  await expect(panel(page).getByText('No referrer data.')).toHaveCount(0);
});

test('a link without clicks shows the empty texts on every tab', async ({ page }) => {
  await openLink(page, empty);
  await expect(panel(page).getByText('No traffic yet. Get some clicks first!')).toBeVisible();
  await expectNoViolations(page);
  await panel(page).getByRole('tab', { name: 'Traffic location' }).click();
  await expect(panel(page).getByText('No country data.')).toBeVisible();
  await expectNoViolations(page);
  await panel(page).getByRole('tab', { name: 'Traffic sources' }).click();
  await expect(panel(page).getByText('No referrer data.')).toBeVisible();
  await expectNoViolations(page);
});

test('Traffic location lists the clicks without a country as Unknown', async ({ page }) => {
  await openLink(page, main, '#stat_tab_locations');
  const rows = panel(page).getByRole('table').getByRole('row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('Unknown');
  await expect(rows.nth(1).getByRole('cell').last()).toHaveText('5');
  await expectNoViolations(page);
});

test('tab fragments open their tab, an unknown one is rewritten, "View statistics" keeps #stats, arrows and Enter work', async ({
  page,
}) => {
  await openLink(page, main, '#stat_tab_nope');
  await expect(panel(page).getByRole('tab', { name: 'Traffic statistics' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page).toHaveURL(/#stat_tab_traffic$/);
  expect(page.url()).not.toContain('nope');

  await page.getByRole('link', { name: 'View statistics' }).click();
  await expect(page).toHaveURL(/#stats$/);
  await expect(panel(page).getByRole('tab', { name: 'Traffic statistics' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  await panel(page).getByRole('tab', { name: 'Traffic statistics' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(panel(page).getByRole('tab', { name: 'Traffic location' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page).toHaveURL(/#stat_tab_locations$/);
  await page.keyboard.press('ArrowRight');
  await expect(panel(page).getByRole('tab', { name: 'Traffic sources' })).toBeFocused();
  await expect(page).toHaveURL(/#stat_tab_sources$/);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('tab', { name: 'Traffic location' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('the panel has no control that edits the link, and the public page link opens the + page', async ({
  page,
}) => {
  await openLink(page, main, '#stat_tab_traffic');
  const section = panel(page);
  await expect(section.getByRole('textbox')).toHaveCount(0);
  await expect(section.getByRole('button', { name: /^(edit|delete|save)/i })).toHaveCount(0);
  const publicLink = section.getByRole('link', { name: 'Public statistics page' });
  await expect(publicLink).toHaveAttribute('href', `${main.shortUrl}+`);
  await publicLink.click();
  await expect(page).toHaveURL(new RegExp(`/${main.keyword}\\+`));
  await expect(
    page.getByRole('heading', { level: 1, name: `Quarterly report ${id}` }),
  ).toBeVisible();
});

test('an unknown id shows the detail page not-found state and no panel', async ({ page }) => {
  await page.goto('/admin/links/999999999#stat_tab_traffic');
  await expect(page.getByRole('heading', { level: 1, name: 'Link not found' })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
});

async function signedOut(browser: Browser) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return { context, page: await context.newPage() };
}

test('without a session the panel sends the visitor to the login; signing in returns to the panel', async ({
  browser,
  playwright,
}) => {
  const user = await createUser(playwright, runAddress(15));
  const { context, page } = await signedOut(browser);
  try {
    await page.goto(`/admin/links/${main.id}#stat_tab_traffic`);
    await expect(page).toHaveURL(new RegExp(`/admin/login\\?next=.*links%2F${main.id}`));
    await expect(page.getByRole('tab')).toHaveCount(0);
    await page.getByLabel('Username').fill(user.username);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/links/${main.id}`));
    await expect(panel(page).getByRole('tab', { name: 'Traffic statistics' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(panel(page).getByRole('img', { name: /^Clicks per day, / })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a tab fragment brings the section into view once; changing tabs does not move the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto(`/admin/links/${main.id}#stat_tab_sources`);
  await expect(
    panel(page).getByRole('tab', { name: 'Traffic sources', selected: true }),
  ).toBeVisible();
  await expect(panel(page)).toBeInViewport();
  const top = await page.evaluate('window.scrollY');
  expect(top).toBeGreaterThan(0);

  await panel(page).getByRole('tab', { name: 'Traffic sources' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(
    panel(page).getByRole('tab', { name: 'Traffic location', selected: true }),
  ).toBeVisible();
  await panel(page).getByRole('tab', { name: 'Traffic statistics' }).click();
  await expect(page).toHaveURL(/#stat_tab_traffic$/);
  expect(await page.evaluate('window.scrollY')).toBe(top);

  // "View statistics" still brings the section into view from the top of the page.
  await page.goto(`/admin/links/${main.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.evaluate('window.scrollY')).toBe(0);
  await page.getByRole('link', { name: 'View statistics' }).click();
  await expect(page).toHaveURL(/#stats$/);
  await expect(panel(page)).toBeInViewport();
});

test('a failed range keeps the figures and the range controls and offers Try again', async ({
  page,
}) => {
  let fail = true;
  await page.route(`**/api/v1/links/${main.id}/stats?*`, async (route) => {
    if (fail) {
      await route.fulfill({
        status: 503,
        headers: { 'Retry-After': '5', 'Content-Type': 'application/problem+json' },
        body: JSON.stringify({
          type: 'urn:shortforge:problem:unavailable',
          title: 'Unavailable',
          status: 503,
          detail: 'Busy.',
          retryAfter: 5,
        }),
      });
    } else {
      await route.continue();
    }
  });
  await openLink(page, main, '#stat_tab_traffic');
  await panel(page)
    .locator('label', { hasText: /^7 days$/ })
    .click();
  await expect(panel(page).getByRole('alert')).toContainText('Try again in 5 seconds');
  await expect(panel(page).getByText('Total clicks')).toBeVisible();
  await expect(panel(page).getByRole('radio', { name: '7 days' })).toBeChecked();
  await expectNoViolations(page);
  fail = false;
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page).getByRole('img', { name: /^Clicks per day, / })).toBeVisible();
});

test('a link deleted while its statistics are open reads "This link does not exist."', async ({
  page,
  playwright,
}) => {
  const [gone] = await seedLinks(playwright, SPEC, address, [
    { keyword: `${id}-gone`, url: `https://link-stats-${id}.example.test/gone` },
  ]);
  if (gone === undefined) throw new Error('not seeded');
  // One click, so that the panel offers the range controls.
  await click(playwright, gone.keyword);
  await expectClickCount(playwright, SPEC, address, gone.id, 1);
  await openLink(page, gone);
  const api = await keyContext(playwright, SPEC, address);
  expect((await api.delete(`/api/v1/links/${gone.id}`)).status()).toBe(204);
  await api.dispose();
  // A new range asks again; the answer is a 404.
  await panel(page)
    .locator('label', { hasText: /^7 days$/ })
    .click();
  await expect(panel(page).getByText('This link does not exist.')).toBeVisible();
});
