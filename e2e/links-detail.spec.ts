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

// The user of this file, with a creation budget of its own: six links are seeded once. Every test
// reads only the link carrying its own token.
const SPEC = 'links-detail';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
  permissions: ['clipboard-read', 'clipboard-write'],
});
test.describe.configure({ mode: 'default' });

const host = (name: string, id: string) => `https://${name}-${id}.example.test`;
const short = (link: SeededLink) => link.shortUrl.replace(/^https?:\/\//, '');

let ids: Record<'open' | 'share' | 'edit' | 'del' | 'gone' | 'idn', string>;
let seeded: Record<string, SeededLink>;

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  ids = {
    open: token(),
    share: token(),
    edit: token(),
    del: token(),
    gone: token(),
    idn: token(),
  };
  const one = async (key: keyof typeof ids, extra: object = {}) => {
    const [link] = await seedLinks(playwright, SPEC, address, [
      {
        keyword: `${ids[key]}-one`,
        url: `${host('site', ids[key])}/one?a=1&b=2`,
        title: `Title ${ids[key]}`,
        ...extra,
      },
    ]);
    if (link === undefined) throw new Error('not seeded');
    return link;
  };
  seeded = {
    open: await one('open'),
    share: await one('share'),
    edit: await one('edit'),
    del: await one('del'),
    gone: await one('gone'),
    idn: await one('idn', { url: `https://bücher-${ids.idn}.test/neu` }),
  };
});

const detailHeading = (page: Page, link: SeededLink) =>
  page.getByRole('heading', { level: 1, name: short(link) });

test('Stats and Share in a row open the detail page at their sections; Copy says Copied!; Back keeps the query', async ({
  page,
}) => {
  const id = ids.open;
  const link = seeded['open'];
  if (link === undefined) throw new Error('not seeded');
  await page.goto(`/admin/?q=${id}`);
  await expect(page.getByRole('link', { name: `Share ${id}-one` })).toBeVisible();

  await page.getByRole('link', { name: `Stats of ${id}-one` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/links/${link.id}#stats$`));
  await expect(detailHeading(page, link)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Statistics' })).toBeInViewport();

  await page.getByRole('link', { name: '← Back to links' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/?\\?q=${id}$`));
  await page.getByRole('link', { name: `Share ${id}-one` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/links/${link.id}#share$`));
  await expect(page.getByRole('region', { name: 'Share' })).toBeInViewport();

  await expect(page.getByRole('textbox', { name: 'Short URL' })).toHaveValue(link.shortUrl);
  await expect(page.getByRole('link', { name: link.url })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(page.getByText(`Title ${id}`, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible();
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(link.shortUrl);
  // The statistics slot holds the statistics panel (its own spec follows its flows).
  await expect(page.getByText('Statistics will appear here.')).toHaveCount(0);
  await expect(page.locator('#stats').getByRole('tab')).toHaveCount(3);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Links' }),
  ).toHaveAttribute('aria-current', 'page');
  await expectNoViolations(page);
});

test('the share box shows the tweet text and counter; Twitter and Facebook are plain links that make no request', async ({
  page,
}) => {
  const link = seeded['share'];
  if (link === undefined) throw new Error('not seeded');
  const outbound: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/(^|\.)(twitter|facebook|x|tumblr)\.com$/.test(url.hostname)) outbound.push(request.url());
  });
  await page.goto(`/admin/links/${link.id}`);
  await expect(detailHeading(page, link)).toBeVisible();

  const text = page.getByRole('textbox', { name: 'Tweet text' });
  const expected = `Title ${ids.share} ${link.shortUrl}`;
  await expect(text).toHaveValue(expected);
  await expect(page.getByText(`${Array.from(expected).length} / 280`)).toBeVisible();

  const twitter = page.getByRole('link', { name: 'Share with Twitter' });
  const facebook = page.getByRole('link', { name: 'Share with Facebook' });
  for (const anchor of [twitter, facebook]) {
    await expect(anchor).toHaveJSProperty('tagName', 'A');
    await expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(anchor).toHaveAttribute('target', '_blank');
  }
  await expect(facebook).toHaveAttribute(
    'href',
    `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link.shortUrl)}`,
  );
  await text.fill('Look & see #1');
  await expect(page.getByText('13 / 280')).toBeVisible();
  await expect(twitter).toHaveAttribute(
    'href',
    'https://twitter.com/intent/tweet?text=Look%20%26%20see%20%231',
  );
  await expect(page.getByText(/tumblr/i)).toHaveCount(0);
  await expect(page.getByText(/bookmarklet/i)).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(outbound).toEqual([]);
  await expectNoViolations(page);
});

test('a Unicode host is shown with its punycode form', async ({ page }) => {
  const link = seeded['idn'];
  if (link === undefined) throw new Error('not seeded');
  await page.goto(`/admin/links/${link.id}`);
  await expect(detailHeading(page, link)).toBeVisible();
  await expect(page.getByText(`Shown in browsers as ${new URL(link.url).hostname}`)).toBeVisible();
  await expect(page.getByText(/Shown in browsers as xn--/)).toBeVisible();
  await expectNoViolations(page);
});

test('Edit updates the page', async ({ page }) => {
  const id = ids.edit;
  const link = seeded['edit'];
  if (link === undefined) throw new Error('not seeded');
  await page.goto(`/admin/links/${link.id}`);
  await expect(detailHeading(page, link)).toBeVisible();
  const opener = page.getByRole('button', { name: 'Edit', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Edit link' });
  await expect(dialog).toBeVisible();
  await expectNoViolations(page);
  await dialog.getByRole('textbox', { name: 'Title' }).fill(`Changed ${id}`);
  await dialog.getByRole('textbox', { name: 'Short keyword' }).fill(`${id}-renamed`);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Link updated' })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: `${id}-renamed` })).toBeVisible();
  await expect(page.getByText(`Changed ${id}`, { exact: true })).toBeVisible();
  // The share box follows the rename: its tweet text holds the new short URL.
  await expect(page.getByRole('textbox', { name: 'Tweet text' })).toHaveValue(
    new RegExp(`^Changed ${id} .*/${id}-renamed$`),
  );
  await expect(page.getByRole('textbox', { name: 'Short URL' })).toHaveValue(
    new RegExp(`/${id}-renamed$`),
  );
  await expect(opener).toBeFocused();
});

test('Delete asks first, Escape cancels, confirming goes back to the list with a notice', async ({
  page,
  playwright,
}) => {
  const id = ids.del;
  const link = seeded['del'];
  if (link === undefined) throw new Error('not seeded');
  await page.goto(`/admin/?q=${id}`);
  await page.getByRole('link', { name: `Stats of ${id}-one` }).click();
  await expect(detailHeading(page, link)).toBeVisible();

  const opener = page.getByRole('button', { name: 'Delete', exact: true });
  await opener.click();
  const dialog = page.getByRole('alertdialog', { name: 'Really delete?' });
  await expect(dialog).toContainText(short(link));
  await expect(dialog).toContainText(link.url);
  await expectNoViolations(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(detailHeading(page, link)).toBeVisible();

  await opener.click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/?\\?q=${id}$`));
  await expect(page.getByRole('status').filter({ hasText: /deleted\.$/ })).toBeVisible();
  await expect(page.getByText('No URLs.')).toBeVisible();

  const api = await keyContext(playwright, SPEC, address);
  expect((await api.get(`/api/v1/links/${link.id}`)).status()).toBe(404);
  await api.dispose();
});

test('a link deleted elsewhere shows "Link not found" after a delete finds nothing', async ({
  page,
  playwright,
}) => {
  const link = seeded['gone'];
  if (link === undefined) throw new Error('not seeded');
  await page.goto(`/admin/links/${link.id}`);
  await expect(detailHeading(page, link)).toBeVisible();
  const api = await keyContext(playwright, SPEC, address);
  expect((await api.delete(`/api/v1/links/${link.id}`)).status()).toBe(204);
  await api.dispose();

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'This link does not exist.' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Link not found' })).toBeVisible();
});

for (const path of ['999999999', 'abc']) {
  test(`/admin/links/${path} shows "Link not found" with a link to the list`, async ({ page }) => {
    await page.goto(`/admin/links/${path}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Link not found' })).toBeVisible();
    await expect(
      page.getByText('This link does not exist. It may have been deleted.'),
    ).toBeVisible();
    await expectNoViolations(page);
    await page.getByRole('link', { name: '← Back to links' }).click();
    await expect(page).toHaveURL(/\/admin\/?$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
  });
}
