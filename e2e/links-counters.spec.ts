import { expect, test } from '@playwright/test';
import {
  addressOf,
  expectNoViolations,
  keyContext,
  linkStorageState,
  seedLinks,
  token,
  type SeededLink,
} from './links.js';

// Runs alone in the `links-serial` project, after every other spec that creates or deletes links,
// so that the overall totals can be compared with the API's.
const SPEC = 'links-counters';
const address = addressOf(SPEC);
test.use({
  storageState: linkStorageState(SPEC),
  extraHTTPHeaders: { 'X-Forwarded-For': address },
});
test.describe.configure({ mode: 'default' });

let id: string;
let seeded: SeededLink[];

test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  id = token();
  seeded = await seedLinks(
    playwright,
    SPEC,
    address,
    [1, 2].map((n) => ({
      keyword: `${id}-${n}`,
      url: `https://counters-${id}.example.test/${n}`,
      title: `Counter ${id} ${n}`,
    })),
  );
});

interface Summary {
  allLinks: number;
  allClicks: number;
}

async function summaryFromApi(playwright: Parameters<typeof keyContext>[0]): Promise<Summary> {
  const api = await keyContext(playwright, SPEC, address);
  try {
    const response = await api.get('/api/v1/links?pageSize=1');
    return ((await response.json()) as { summary: Summary }).summary;
  } finally {
    await api.dispose();
  }
}

const en = new Intl.NumberFormat('en-US');

test('the totals equal the API summary; a delete leaves one link fewer and the same clicks', async ({
  page,
  playwright,
}) => {
  await page.goto('/admin/');
  const totals = page.getByLabel('Totals');
  const before = await summaryFromApi(playwright);
  await expect(totals).toContainText(`${en.format(before.allLinks)}links`);
  await expect(totals).toContainText(`${en.format(before.allClicks)}clicks in total`);
  await expectNoViolations(page);

  // Delete one seeded link in the browser.
  await page.goto(`/admin/?q=${id}-1`);
  await page.getByRole('button', { name: `Delete ${id}-1` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /deleted\.$/ })).toBeVisible();

  const after = await summaryFromApi(playwright);
  expect(after.allLinks).toBe(before.allLinks - 1);
  expect(after.allClicks).toBe(before.allClicks);
  // The header shows what the server now says: refetched, not adjusted in the browser.
  await expect(totals).toContainText(`${en.format(after.allLinks)}links`);
  await expect(totals).toContainText(`${en.format(after.allClicks)}clicks in total`);
  expect(seeded).toHaveLength(2);
});
