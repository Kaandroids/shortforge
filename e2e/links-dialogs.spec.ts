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

// The user of this file, with a creation budget of its own: six links are seeded once and at most
// four are created through the browser. Every test reads only the links carrying its own token.
const SPEC = 'links-dialogs';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
  permissions: ['clipboard-read', 'clipboard-write'],
});
test.describe.configure({ mode: 'default' });

const host = (name: string, id: string) => `https://${name}-${id}.example.test`;

let ids: Record<'taken' | 'existing' | 'all' | 'cancel' | 'gone', string>;
let seeded: Record<string, SeededLink[]>;

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  ids = { taken: token(), existing: token(), all: token(), cancel: token(), gone: token() };
  const one = (key: keyof typeof ids, extra: object = {}) => ({
    keyword: `${ids[key]}-one`,
    url: `${host('site', ids[key])}/one`,
    title: `Title ${ids[key]}`,
    ...extra,
  });
  seeded = {
    taken: await seedLinks(playwright, SPEC, address, [one('taken')]),
    existing: await seedLinks(playwright, SPEC, address, [one('existing')]),
    all: await seedLinks(playwright, SPEC, address, [one('all')]),
    cancel: await seedLinks(playwright, SPEC, address, [one('cancel')]),
    gone: await seedLinks(playwright, SPEC, address, [one('gone')]),
  };
});

const rows = (page: Page) =>
  page
    .getByRole('table', { name: /^Links, sorted by/ })
    .getByRole('row')
    .filter({ has: page.getByRole('cell') });

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/admin/?${query}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
}

async function openAdd(page: Page) {
  const opener = page.getByRole('button', { name: 'Add link' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Add link' });
  await expect(dialog).toBeVisible();
  return { dialog, opener };
}

async function openEdit(page: Page, keyword: string) {
  const opener = page.getByRole('button', { name: `Edit ${keyword}` });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Edit link' });
  await expect(dialog).toBeVisible();
  return { dialog, opener };
}

test('create with a custom keyword shows the short URL, Copy says Copied!, Open details leads to the link', async ({
  page,
}) => {
  const id = token();
  await open(page, `q=${id}`);
  await expect(page.getByText('No URLs.')).toBeVisible();
  const { dialog, opener } = await openAdd(page);
  // Focus starts in the first field; the form passes the accessibility check.
  await expect(dialog.getByRole('textbox', { name: /Long URL/ })).toBeFocused();
  await expectNoViolations(page);

  await dialog.getByRole('textbox', { name: /Long URL/ }).fill(`${host('create', id)}/doc`);
  await dialog.getByRole('textbox', { name: /Custom keyword/ }).fill(`${id}-doc`);
  await dialog.getByRole('textbox', { name: /Title/ }).fill(`Doc ${id}`);
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/links') && r.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  const link = (await (await created).json()) as SeededLink;
  expect(link.keyword).toBe(`${id}-doc`);

  await expect(dialog.getByText('Link created')).toBeVisible();
  await expect(dialog.getByText(`/${id}-doc`)).toBeVisible();
  await expectNoViolations(page);
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied!' })).toBeVisible();
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(link.shortUrl);

  // The list is fetched again behind the dialog and shows the new link.
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(`${id}-doc`);

  const second = await openAdd(page);
  await second.dialog.getByRole('textbox', { name: /Long URL/ }).fill(`${host('create2', id)}/b`);
  await second.dialog.getByRole('button', { name: 'Shorten' }).click();
  await second.dialog.getByRole('link', { name: 'Open details' }).click();
  await expect(page).toHaveURL(/\/admin\/links\/\d+$/);
});

test('an empty URL shows an inline error and sends no request', async ({ page }) => {
  await open(page, `q=${token()}`);
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/links')) {
      posts.push(request.url());
    }
  });
  const { dialog } = await openAdd(page);
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  const field = dialog.getByRole('textbox', { name: /Long URL/ });
  await expect(dialog.getByText('Enter the long URL')).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toBeFocused();
  await expectNoViolations(page);
  // Escape closes the dialog and focus goes back to the opener.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add link' })).toBeFocused();
  expect(posts).toEqual([]);
});

test('a URL typed without a scheme is sent as https://', async ({ page }) => {
  const id = token();
  await open(page, `q=${id}`);
  const { dialog } = await openAdd(page);
  await dialog.getByRole('textbox', { name: /Long URL/ }).fill(`create3-${id}.example.test/${id}`);
  const request = page.waitForRequest(
    (r) => r.url().endsWith('/api/v1/links') && r.method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  // No keyword and no title are sent when the fields are empty.
  expect((await request).postDataJSON()).toEqual({
    url: `https://create3-${id}.example.test/${id}`,
  });
  await expect(dialog.getByText('Link created')).toBeVisible();
});

test('a taken keyword shows its error under Keyword and keeps the input; a reserved one names the rule', async ({
  page,
}) => {
  const id = ids.taken;
  await open(page, `q=${id}`);
  const { dialog } = await openAdd(page);
  const url = dialog.getByRole('textbox', { name: /Long URL/ });
  const keyword = dialog.getByRole('textbox', { name: /Custom keyword/ });
  await url.fill(`${host('other', id)}/x`);
  await keyword.fill(`${id}-one`);
  await dialog.getByRole('textbox', { name: /Title/ }).fill('Kept title');
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  await expect(dialog.getByText('This keyword is already taken')).toBeVisible();
  await expect(keyword).toHaveAttribute('aria-invalid', 'true');
  await expect(keyword).toBeFocused();
  await expect(keyword).toHaveValue(`${id}-one`);
  await expect(url).toHaveValue(`${host('other', id)}/x`);
  await expect(dialog.getByRole('textbox', { name: /Title/ })).toHaveValue('Kept title');
  await expectNoViolations(page);

  await keyword.fill('admin');
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  await expect(dialog.getByText('This keyword is reserved')).toBeVisible();
  await expect(dialog.getByText('This keyword is already taken')).toBeHidden();
});

test('a URL that already has a short link shows that link instead of an error', async ({
  page,
}) => {
  const id = ids.existing;
  const existing = seeded['existing']?.[0];
  if (existing === undefined) throw new Error('not seeded');
  await open(page, `q=${id}`);
  const { dialog } = await openAdd(page);
  await dialog.getByRole('textbox', { name: /Long URL/ }).fill(existing.url);
  await dialog.getByRole('button', { name: 'Shorten' }).click();
  await expect(dialog.getByText('This URL already has a short link')).toBeVisible();
  await expect(dialog.getByText(`/${existing.keyword}`)).toBeVisible();
  await expect(dialog.getByText('Link created')).toBeHidden();
  await expectNoViolations(page);
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await expect(rows(page)).toHaveCount(1);
});

test('edit changes keyword, URL and title together; the warning shows; the list shows the saved keyword', async ({
  page,
}) => {
  const id = ids.all;
  await open(page, `q=${id}`);
  const { dialog, opener } = await openEdit(page, `${id}-one`);
  await expect(dialog.getByRole('textbox', { name: 'Short keyword' })).toBeFocused();
  await expect(dialog.getByText(/clicks \(kept\)/)).toBeVisible();
  await expect(dialog.getByText(/stops working/)).toBeHidden();

  const keyword = dialog.getByRole('textbox', { name: 'Short keyword' });
  await keyword.fill(`${id}-renamed`);
  await expect(dialog.getByText(/stops working/)).toBeVisible();
  await expectNoViolations(page);
  await dialog.getByRole('textbox', { name: 'Long URL' }).fill(`site-${id}.example.test/changed`);
  await dialog.getByRole('textbox', { name: 'Title' }).fill(`Changed ${id}`);
  const patch = page.waitForRequest((r) => r.method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save' }).click();
  expect((await patch).postDataJSON()).toEqual({
    keyword: `${id}-renamed`,
    url: `https://site-${id}.example.test/changed`,
    title: `Changed ${id}`,
  });
  await expect(page.getByRole('status').filter({ hasText: 'Link updated' })).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(`${id}-renamed`);
  await expect(rows(page).first()).toContainText(`Changed ${id}`);
  await expect(opener).toBeHidden();
});

test('Cancel discards the input, and an unchanged save succeeds', async ({ page }) => {
  const id = ids.cancel;
  await open(page, `q=${id}`);
  const first = await openEdit(page, `${id}-one`);
  await first.dialog.getByRole('textbox', { name: 'Short keyword' }).fill(`${id}-nope`);
  await first.dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(first.dialog).toBeHidden();
  await expect(first.opener).toBeFocused();
  await expect(rows(page).first()).toContainText(`${id}-one`);

  const second = await openEdit(page, `${id}-one`);
  await expect(second.dialog.getByRole('textbox', { name: 'Short keyword' })).toHaveValue(
    `${id}-one`,
  );
  const patch = page.waitForRequest((r) => r.method() === 'PATCH');
  await second.dialog.getByRole('button', { name: 'Save' }).click();
  expect((await patch).postDataJSON()).toEqual({});
  await expect(page.getByRole('status').filter({ hasText: 'Link updated' })).toBeVisible();
  await expect(rows(page).first()).toContainText(`${id}-one`);
});

test('editing a link deleted elsewhere shows a not found error notification', async ({
  page,
  playwright,
}) => {
  const id = ids.gone;
  await open(page, `q=${id}`);
  const { dialog } = await openEdit(page, `${id}-one`);
  const api = await keyContext(playwright, SPEC, address);
  expect((await api.delete(`/api/v1/links/${seeded['gone']?.[0]?.id}`)).status()).toBe(204);
  await api.dispose();

  await dialog.getByRole('button', { name: 'Save' }).click();
  const notice = page.getByRole('alert').filter({ hasText: 'This link does not exist.' });
  await expect(notice).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('No URLs.')).toBeVisible();
  // The row of the opener is gone: focus goes to the heading.
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeFocused();
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toBeHidden();
});
