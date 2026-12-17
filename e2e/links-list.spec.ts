import { expect, test, type Page } from '@playwright/test';
import {
  addressOf,
  expectNoViolations,
  keyContext,
  linkStorageState,
  searchOf,
  seedLinks,
  token,
  type SeededLink,
} from './links.js';

// The user of this file, with a creation budget of its own: at most 40 links are seeded, once, and
// every test reads only the links carrying its own token.
const SPEC = 'links-list';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
});
test.describe.configure({ mode: 'default' });

const host = (name: string, id: string) => `https://${name}-${id}.example.test`;
const longPath = `/guide/${'segment/'.repeat(14)}end`;

let ids: Record<
  'rows' | 'search' | 'filters' | 'sort' | 'paging' | 'clear' | 'del' | 'stale',
  string
>;
let seeded: Record<string, SeededLink[]>;

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  ids = {
    rows: token(),
    search: token(),
    filters: token(),
    sort: token(),
    paging: token(),
    clear: token(),
    del: token(),
    stale: token(),
  };
  const make = (key: keyof typeof ids, count: number, extra: (n: number) => object = () => ({})) =>
    Array.from({ length: count }, (_, n) => ({
      keyword: `${ids[key]}-${String(n + 1).padStart(2, '0')}`,
      url: `${host('site', ids[key])}/page-${n + 1}`,
      title: `Title ${ids[key]} ${n + 1}`,
      ...extra(n),
    }));
  seeded = {
    rows: await seedLinks(playwright, SPEC, address, [
      {
        keyword: `${ids.rows}-long`,
        url: `${host('docs', ids.rows)}${longPath}`,
        title: `A title for ${ids.rows} that is long enough to be cut by the width of its column in the table`,
      },
      // No title is given: the long URL becomes the title (the host does not resolve).
      { keyword: `${ids.rows}-plain`, url: `${host('plain', ids.rows)}/x` },
    ]),
    search: await seedLinks(playwright, SPEC, address, [
      {
        keyword: `${ids.search}-alpha`,
        url: `${host('alpha', ids.search)}/one`,
        title: `Gamma ${ids.search}`,
      },
      {
        keyword: `${ids.search}-beta`,
        url: `${host('beta', ids.search)}/two`,
        title: `Delta ${ids.search}`,
      },
      {
        keyword: `${ids.search}-zeta`,
        url: `${host('zeta', ids.search)}/three`,
        title: `Epsilon ${ids.search}`,
      },
      // The one plain-http link: its URL is searched with the protocol typed into the address.
      {
        keyword: `${ids.search}-plain`,
        url: `http://plain-${ids.search}.example.test/four`,
        title: `Plain ${ids.search}`,
      },
    ]),
    filters: await seedLinks(playwright, SPEC, address, make('filters', 2)),
    sort: await seedLinks(playwright, SPEC, address, [
      { keyword: `${ids.sort}-b`, url: `${host('s', ids.sort)}/b`, title: `Bee ${ids.sort}` },
      { keyword: `${ids.sort}-a`, url: `${host('s', ids.sort)}/a`, title: `Ant ${ids.sort}` },
      { keyword: `${ids.sort}-c`, url: `${host('s', ids.sort)}/c`, title: `Cat ${ids.sort}` },
    ]),
    paging: await seedLinks(playwright, SPEC, address, make('paging', 23)),
    clear: await seedLinks(playwright, SPEC, address, make('clear', 2)),
    del: await seedLinks(playwright, SPEC, address, make('del', 2)),
    stale: await seedLinks(playwright, SPEC, address, make('stale', 1)),
  };
});

const table = (page: Page) => page.getByRole('table', { name: /^Links, sorted by/ });
const dataRows = (page: Page) =>
  table(page)
    .getByRole('row')
    .filter({ has: page.getByRole('cell') });

/** Clicks Search and waits until the list asks the server for the new view. */
async function applySearch(page: Page, expected: string): Promise<void> {
  const answered = page.waitForResponse(
    (response) => response.url().includes('/api/v1/links?') && response.url().includes(expected),
  );
  await page.getByRole('button', { name: 'Search' }).click();
  await answered;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/admin/?${query}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
}

test('rows show the title or the URL, cut with the full text in a tooltip, and four actions', async ({
  page,
}) => {
  const id = ids.rows;
  await open(page, `q=${id}`);
  await expect(dataRows(page)).toHaveCount(2);

  const long = dataRows(page).filter({ hasText: `${id}-long` });
  await expect(long.getByText(/^A title for /)).toBeVisible();
  const fullUrl = `${host('docs', id)}${longPath}`;
  const anchor = long.getByRole('link', { name: fullUrl });
  await expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(anchor).toHaveAttribute('target', '_blank');
  // Cut by CSS on one line, with an ellipsis.
  await expect(anchor).toHaveCSS('text-overflow', 'ellipsis');
  await expect(anchor).toHaveCSS('white-space', 'nowrap');
  await expect(anchor).toHaveCSS('overflow', 'hidden');
  await anchor.hover();
  await expect(page.getByRole('tooltip')).toHaveText(fullUrl);

  // No title: the long URL stands in for it.
  const plain = dataRows(page).filter({ hasText: `${id}-plain` });
  await expect(plain.getByText(`${host('plain', id)}/x`, { exact: true })).toHaveCount(2);

  for (const row of [long, plain]) {
    const keyword = row === long ? `${id}-long` : `${id}-plain`;
    await expect(row.getByRole('link', { name: `Stats of ${keyword}` })).toBeVisible();
    await expect(row.getByRole('link', { name: `Share ${keyword}` })).toBeVisible();
    await expect(row.getByRole('button', { name: `Edit ${keyword}` })).toBeVisible();
    await expect(row.getByRole('button', { name: `Delete ${keyword}` })).toBeVisible();
  }
  await expect(long.getByRole('link', { name: `Stats of ${id}-long` })).toHaveAttribute(
    'href',
    `/admin/links/${seeded['rows']?.[0]?.id}#stats`,
  );
});

test('search by keyword, by URL with a protocol and by title; the address holds the view', async ({
  page,
}) => {
  const id = ids.search;
  await open(page, '');
  const box = page.getByRole('textbox', { name: 'Search text' });

  await box.fill(`${id}-alpha`);
  await box.press('Enter');
  await expect(dataRows(page)).toHaveCount(1);
  expect(searchOf(page)).toBe(`?q=${id}-alpha`);

  // A search text with a protocol, through the address bar and through the form.
  await box.fill(`https://beta-${id}.example.test`);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(dataRows(page)).toHaveCount(1);
  await expect(dataRows(page).first()).toContainText(`${id}-beta`);
  expect(new URLSearchParams(searchOf(page)).get('q')).toBe(`https://beta-${id}.example.test`);

  // By title only.
  await box.fill(`Gamma ${id}`);
  await box.press('Enter');
  await expect(dataRows(page)).toHaveCount(1);
  await expect(dataRows(page).first()).toContainText(`${id}-alpha`);
  const view = searchOf(page);

  // Reloading restores the view; so does opening the copied address in a new page.
  await page.reload();
  await expect(box).toHaveValue(`Gamma ${id}`);
  await expect(dataRows(page)).toHaveCount(1);
  const other = await page.context().newPage();
  await other.goto(`/admin/${view}`);
  await expect(other.getByRole('textbox', { name: 'Search text' })).toHaveValue(`Gamma ${id}`);
  await other.close();

  // Back steps through the list states.
  await page.goBack();
  await expect(box).toHaveValue(`https://beta-${id}.example.test`);
  await expect(dataRows(page).first()).toContainText(`${id}-beta`);

  // The "In" selector narrows the search to one field.
  await open(page, `q=${id}`);
  await expect(dataRows(page)).toHaveCount(4);
  await page.getByRole('combobox', { name: 'In' }).click();
  await page.getByRole('option', { name: 'Title' }).click();
  await box.fill(`Epsilon ${id}`);
  await box.press('Enter');
  await expect(dataRows(page)).toHaveCount(1);
  expect(new URLSearchParams(searchOf(page)).get('field')).toBe('title');

  // An http:// text typed into the address bar.
  await page.goto(`/admin/?q=${encodeURIComponent(`http://plain-${id}.example.test`)}`);
  await expect(dataRows(page)).toHaveCount(1);
  await expect(dataRows(page).first()).toContainText(`${id}-plain`);
  await expect(box).toHaveValue(`http://plain-${id}.example.test`);
});

test('the click and date filters, and the server message under a refused value', async ({
  page,
  request,
}) => {
  const id = ids.filters;
  await open(page, `q=${id}`);
  await expect(dataRows(page)).toHaveCount(2);

  // No link has a click: "more than 0" matches none, "fewer than 1" matches both.
  await page.getByRole('combobox', { name: 'Clicks', exact: true }).click();
  await page.getByRole('option', { name: 'more than' }).click();
  await page.getByRole('textbox', { name: 'Number of clicks' }).fill('0');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('No URLs.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Clicks', exact: true }).click();
  await page.getByRole('option', { name: 'fewer than' }).click();
  await page.getByRole('textbox', { name: 'Number of clicks' }).fill('1');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(dataRows(page)).toHaveCount(2);

  // The links were made today in the site's time zone, which the site tells.
  const site = (await (await request.get('/api/v1/site')).json()) as { siteTimezone: string };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: site.siteTimezone }).format(
    new Date(),
  );
  await open(page, `q=${id}`);
  await page.getByRole('combobox', { name: 'Created', exact: true }).click();
  await page.getByRole('option', { name: 'between' }).click();
  await page.getByLabel('From date').fill(today);
  await page.getByLabel('To date').fill(today);
  await applySearch(page, 'dateOp=between');
  await expect(dataRows(page)).toHaveCount(2);
  expect(searchOf(page)).toContain(`dateOp=between&dateFrom=${today}&dateTo=${today}`);

  await page.getByLabel('From date').fill('2001-01-01');
  await page.getByLabel('To date').fill('2001-01-02');
  await applySearch(page, 'dateTo=2001-01-02');
  await expect(page.getByText('No URLs.')).toBeVisible();

  // An incomplete filter: the server's message sits beside the field.
  await page.getByLabel('To date').fill('');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).not.toHaveURL(/dateTo=/);
  await expect(page.getByText('Give the date')).toBeVisible();
  await expect(page.getByLabel('To date')).toHaveAttribute('aria-invalid', 'true');

  // An invalid value typed into the address bar.
  await open(page, `q=${id}&clicksOp=gt&clicks=abc`);
  await expect(page.getByText('Use a whole number of 0 or more')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Number of clicks' })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expect(page.getByRole('alert')).toContainText('Validation failed');
});

test('sorting by a header with the keyboard, with aria-sort following', async ({ page }) => {
  const id = ids.sort;
  await open(page, `q=${id}`);
  const firstKeyword = () => dataRows(page).first().getByRole('link').first();
  const shortHeader = page.getByRole('columnheader', { name: /Short URL/ });
  await expect(shortHeader).toHaveAttribute('aria-sort', 'none');
  await expect(page.getByRole('columnheader', { name: /Created/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  );

  await shortHeader.getByRole('button').focus();
  await page.keyboard.press('Enter');
  await expect(shortHeader).toHaveAttribute('aria-sort', 'ascending');
  await expect(firstKeyword()).toHaveText(new RegExp(`${id}-a$`));
  expect(new URLSearchParams(searchOf(page)).get('sort')).toBe('keyword');
  // Focus stays on the header button.
  await expect(shortHeader.getByRole('button')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(shortHeader).toHaveAttribute('aria-sort', 'descending');
  await expect(firstKeyword()).toHaveText(new RegExp(`${id}-c$`));
  await expect(table(page)).toHaveAccessibleName(/sorted by Short URL, descending/);
});

test('paging with page numbers, First and Last, a page size and the counters', async ({ page }) => {
  const id = ids.paging;
  await open(page, `q=${id}&pageSize=10`);
  await expect(dataRows(page)).toHaveCount(10);
  await expect(page.getByText('Display 1 to 10 of 23 URLs, counting 0 clicks')).toBeVisible();
  const pages = page.getByRole('navigation', { name: 'Pages' }).or(page.getByLabel('Pages'));
  await expect(pages.getByRole('button', { name: 'Page 3' })).toBeVisible();
  await expect(pages.getByRole('button', { name: 'First page' })).toBeVisible();

  await pages.getByRole('button', { name: 'Page 2' }).click();
  await expect(page.getByText('Display 11 to 20 of 23 URLs, counting 0 clicks')).toBeVisible();
  // The page links keep the search and the page size.
  expect(searchOf(page)).toBe(`?q=${id}&page=2&pageSize=10`);
  expect(new URLSearchParams(searchOf(page)).get('q')).toBe(id);
  expect(new URLSearchParams(searchOf(page)).get('pageSize')).toBe('10');

  await pages.getByRole('button', { name: 'Last page' }).click();
  await expect(dataRows(page)).toHaveCount(3);
  await expect(page.getByText('Display 21 to 23 of 23 URLs, counting 0 clicks')).toBeVisible();
  await pages.getByRole('button', { name: 'First page' }).click();
  await expect(page.getByText('Display 1 to 10 of 23 URLs, counting 0 clicks')).toBeVisible();
  expect(new URLSearchParams(searchOf(page)).get('page')).toBeNull();

  // Rows per page offers 10, 25, 50 and 100; 25 shows all 23.
  await page.getByRole('combobox', { name: 'Rows per page' }).click();
  await expect(page.getByRole('option')).toHaveText(['10', '25', '50', '100']);
  await page.getByRole('option', { name: '25' }).click();
  await expect(dataRows(page)).toHaveCount(23);
  await expect(page.getByText('Display 1 to 23 of 23 URLs, counting 0 clicks')).toBeVisible();
});

test('Clear resets the search, the filters, the sort and the page', async ({ page }) => {
  const id = ids.clear;
  await open(page, `q=${id}&sort=keyword&order=desc&clicksOp=lt&clicks=5&pageSize=10`);
  await expect(dataRows(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(page.getByRole('textbox', { name: 'Search text' })).toHaveValue('');
  await expect(page.getByRole('textbox', { name: 'Number of clicks' })).toHaveValue('');
  await expect(page.getByRole('columnheader', { name: /Created/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
});

test('a search without a match shows "No URLs." and the hint', async ({ page }) => {
  await open(page, `q=${ids.clear}-nothing-like-this`);
  await expect(page.getByText('No URLs.')).toBeVisible();
  await expect(page.getByText('Try being less specific')).toBeVisible();
  await expect(table(page)).toHaveCount(0);
});

test('delete asks first; Escape cancels; confirming removes the row and the line shows one link fewer', async ({
  page,
}) => {
  const id = ids.del;
  await open(page, `q=${id}`);
  await expect(page.getByText('Display 1 to 2 of 2 URLs, counting 0 clicks')).toBeVisible();
  const [first] = seeded['del'] ?? [];
  if (first === undefined) throw new Error('no link seeded');
  const opener = page.getByRole('button', { name: `Delete ${id}-01` });

  await opener.click();
  const dialog = page.getByRole('alertdialog', { name: 'Really delete?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(first.shortUrl.replace(/^https?:\/\//, ''));
  await expect(dialog).toContainText(`Title ${id} 1`);
  await expect(dialog).toContainText(first.url);
  await expectNoViolations(page);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(dataRows(page)).toHaveCount(2);

  await opener.click();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /deleted\.$/ })).toBeVisible();
  await expect(dataRows(page)).toHaveCount(1);
  await expect(page.getByText('Display 1 to 1 of 1 URLs, counting 0 clicks')).toBeVisible();
  // The row of the opener is gone: focus goes to the heading.
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeFocused();
  // The success notice closes by itself.
  await expect(page.getByRole('status').filter({ hasText: /deleted\.$/ })).toBeHidden({
    timeout: 9_000,
  });
});

test('deleting a link that is already gone shows an error that stays until it is closed', async ({
  page,
  playwright,
}) => {
  const id = ids.stale;
  await open(page, `q=${id}`);
  await expect(dataRows(page)).toHaveCount(1);
  await page.getByRole('button', { name: `Delete ${id}-01` }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();

  // Deleted through the API in the meantime.
  const api = await keyContext(playwright, SPEC, address);
  const link = seeded['stale']?.[0];
  expect((await api.delete(`/api/v1/links/${link?.id}`)).status()).toBe(204);
  await api.dispose();

  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  const notice = page.getByRole('alert').filter({ hasText: 'This link does not exist.' });
  await expect(notice).toBeVisible();
  await expect(page.getByText('No URLs.')).toBeVisible();
  // It stays well past the 5 seconds of a success notice.
  await page.waitForTimeout(6_500);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toBeHidden();
});

test('the list has no accessibility violation', async ({ page }) => {
  await open(page, `q=${ids.rows}`);
  await expect(dataRows(page)).toHaveCount(2);
  await expectNoViolations(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await expectNoViolations(page);
});
