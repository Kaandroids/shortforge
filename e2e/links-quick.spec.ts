import { expect, test, type Page } from '@playwright/test';
import {
  addressOf,
  expectNoViolations,
  keyContext,
  linkStorageState,
  seedLinks,
  token,
  type SeededLink,
} from './links.js';
import { baseURL } from './users.js';

// The user of this file, with a creation budget of its own: one link is seeded and at most two are
// created through the browser. Every test reads only the links carrying its own token.
const SPEC = 'links-quick';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
  permissions: ['clipboard-read', 'clipboard-write'],
});
test.describe.configure({ mode: 'default' });

const host = (name: string, id: string) => `https://${name}-${id}.example.test`;
/** The form ignores Shorten for 500 ms after it appears pre-filled. */
const GUARD_MS = 600;

let taken: SeededLink;
const takenId = token();

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  const [first] = await seedLinks(playwright, SPEC, address, [
    {
      keyword: `${takenId}-kw`,
      url: `${host('seed', takenId)}/one`,
      title: `Seeded ${takenId}`,
    },
  ]);
  if (first === undefined) throw new Error('the seeded link is missing');
  taken = first;
});

/** The number of links that carry the token, read through the API with the spec's key. */
async function countFor(playwright: Parameters<typeof keyContext>[0], id: string): Promise<number> {
  const context = await keyContext(playwright, SPEC, address);
  try {
    const response = await context.get(`/api/v1/links?q=${id}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { totalItems: number }).totalItems;
  } finally {
    await context.dispose();
  }
}

const quickAddress = (params: Record<string, string>) =>
  `/admin/new?${new URLSearchParams(params).toString()}`;

async function expectForm(page: Page, values: { url: string; title: string; keyword: string }) {
  await expect(page.getByRole('textbox', { name: /Long URL/ })).toHaveValue(values.url);
  await expect(page.getByRole('textbox', { name: /^Title/ })).toHaveValue(values.title);
  await expect(page.getByRole('textbox', { name: /Custom keyword/ })).toHaveValue(values.keyword);
}

test('quick shorten pre-fills the form, creates nothing by opening, then creates on Shorten and opens the details', async ({
  page,
  playwright,
}) => {
  const id = token();
  const values = { url: `${host('quick', id)}/page`, title: `Quick ${id}`, keyword: `${id}-q` };
  const before = await countFor(playwright, id);
  await page.goto(quickAddress(values));
  await expect(page.getByRole('heading', { level: 1, name: 'Quick shorten' })).toBeVisible();
  await expectForm(page, values);
  // Shorten is never focused on load.
  await expect(page.getByRole('button', { name: 'Shorten' })).not.toBeFocused();
  await expectNoViolations(page);
  // Opening created nothing, however long the page stays open.
  await page.waitForTimeout(GUARD_MS);
  expect(await countFor(playwright, id)).toBe(before);

  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/links') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Shorten' }).click();
  const link = (await (await created).json()) as SeededLink;
  expect(link.keyword).toBe(values.keyword);
  await expect(page.getByText('Link created')).toBeVisible();
  await expectNoViolations(page);
  expect(await countFor(playwright, id)).toBe(before + 1);

  await page.getByRole('link', { name: 'Open details' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/links/${link.id}$`));
});

test('a taken keyword shows the field error and keeps the title and URL', async ({ page }) => {
  const id = token();
  const values = { url: `${host('again', id)}/page`, title: `Again ${id}`, keyword: taken.keyword };
  await page.goto(quickAddress(values));
  await expectForm(page, values);
  await page.waitForTimeout(GUARD_MS);
  await page.getByRole('button', { name: 'Shorten' }).click();
  await expect(page.getByText('This keyword is already taken')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /Custom keyword/ })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expectForm(page, values);
  await expectNoViolations(page);
  // The page stays usable: a free keyword now works.
  await page.getByRole('textbox', { name: /Custom keyword/ }).fill(`${id}-free`);
  await page.getByRole('button', { name: 'Shorten' }).click();
  await expect(page.getByText('Link created')).toBeVisible();
});

test('a signed-out visitor is sent to the sign-in with the pre-filled address kept', async ({
  browser,
}) => {
  const id = token();
  const target = `${host('signed-out', id)}/page`;
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'X-Forwarded-For': address },
  });
  try {
    const page = await context.newPage();
    await page.goto(quickAddress({ url: target }));
    await expect(page).toHaveURL(/\/admin\/login\?next=/);
    const next = new URL(page.url()).searchParams.get('next');
    expect(next).toBe(`/new?url=${encodeURIComponent(target)}`);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('/admin?u=… shows the link list and creates nothing', async ({ page, playwright }) => {
  const id = token();
  const before = await countFor(playwright, id);
  await page.goto(`/admin?u=${encodeURIComponent(`${host('old', id)}/page`)}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
  await page.waitForTimeout(GUARD_MS);
  expect(await countFor(playwright, id)).toBe(before);
});

test('the Tools page sets the bookmarklet from code, cancels a click and copies the code', async ({
  page,
  context,
}) => {
  await page.goto('/admin/tools');
  await expect(page.getByRole('heading', { level: 1, name: 'Tools' })).toBeVisible();
  const button = page.getByRole('link', { name: 'Shorten with Shortforge' });
  const href = await button.getAttribute('href');
  expect(href).toMatch(/^javascript:/);
  expect(href).toContain(JSON.stringify(`${new URL(baseURL).origin}/admin/new?url=`));
  await expectNoViolations(page);

  const opened: string[] = [];
  context.on('page', (opened_) => opened.push(opened_.url()));
  await button.click();
  await expect(page.getByRole('status')).toHaveText('Drag this button to your bookmarks bar');
  await page.waitForTimeout(300);
  expect(opened).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/admin/tools');

  await page.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible();
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(href);
  await expect(
    page.getByText(`${new URL(baseURL).origin}/https://example.com/page`, { exact: true }),
  ).toBeVisible();
});

test('Try it opens quick shorten pre-filled', async ({ page }) => {
  await page.goto('/admin/tools');
  await page.getByRole('link', { name: /Try it/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Quick shorten' })).toBeVisible();
  await expectForm(page, { url: 'https://example.com/', title: 'Example Domain', keyword: '' });
});

test('the bookmarklet keeps a title with &, # and quotes, and a URL with a query, intact', async ({
  page,
}) => {
  const id = token();
  await page.goto('/admin/tools');
  const href = await page
    .getByRole('link', { name: 'Shorten with Shortforge' })
    .getAttribute('href');
  expect(href).not.toBeNull();
  const title = `Tom & Jerry #1 "quoted" 'single' ${id}`;
  const pageUrl = `${host('source', id)}/path?x=1&y=a%20b`;

  // A page on another site; no request leaves the machine.
  await page.route(`${host('source', id)}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>${title.replace(/&/g, '&amp;')}</title><p>source</p>`,
    }),
  );
  await page.goto(pageUrl);
  // The code is run as the browser would run it from the bookmarks bar, with `window.open` recorded.
  const recorded = await page.evaluate(`(() => {
    const calls = [];
    window.open = (...args) => { calls.push(args); return null; };
    (0, eval)(${JSON.stringify((href ?? '').slice('javascript:'.length))});
    return calls;
  })()`);
  const [call] = recorded as [string, string, string][];
  expect(call?.[1]).toBe('_blank');
  expect(call?.[2]).toBe('noopener');
  const opened = new URL(call?.[0] ?? '');
  expect(opened.origin).toBe(new URL(baseURL).origin);
  expect(opened.pathname).toBe('/admin/new');

  await page.goto(`${opened.pathname}${opened.search}`);
  await expectForm(page, { url: pageUrl, title, keyword: '' });
});

test('a short URL with an address typed after the slash opens quick shorten with the whole target', async ({
  page,
}) => {
  const id = token();
  const target = `${host('prefix', id)}/page?a=1&b=2`;
  await page.goto(`/${target}`);
  await expect(page).toHaveURL(
    new RegExp(
      `/admin/new\\?url=${encodeURIComponent(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
    ),
  );
  await expectForm(page, { url: target, title: '', keyword: '' });
});
