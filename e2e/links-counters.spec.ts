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
import { expectClickCount, visitor } from './redirect.js';
import { runAddress } from './users.js';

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

async function totalsFromStats(
  playwright: Parameters<typeof keyContext>[0],
): Promise<{ totalLinks: number; totalClicks: number }> {
  const api = await keyContext(playwright, SPEC, address);
  try {
    const response = await api.get('/api/v1/stats');
    expect(response.status()).toBe(200);
    const { totalLinks, totalClicks } = (await response.json()) as {
      totalLinks: number;
      totalClicks: number;
    };
    return { totalLinks, totalClicks };
  } finally {
    await api.dispose();
  }
}

const en = new Intl.NumberFormat('en-US');

test('the totals equal the API summary; a delete leaves one link fewer and the clicks of that link fewer', async ({
  page,
  playwright,
}) => {
  // Three visitors click the link that is deleted below, and one the link that stays.
  const [doomed, kept] = seeded;
  if (doomed === undefined || kept === undefined) throw new Error('the seeded links are missing');
  const client = await visitor(playwright, runAddress(12));
  try {
    for (const [keyword, count] of [
      [doomed.keyword, 3],
      [kept.keyword, 1],
    ] as const) {
      for (let n = 0; n < count; n += 1) {
        // Each request from a prefix of its own, so the cap per address and link does not apply.
        const response = await client.get(`/${keyword}`, {
          maxRedirects: 0,
          headers: { 'X-Forwarded-For': runAddress(12) },
        });
        expect(response.status()).toBe(302);
      }
    }
  } finally {
    await client.dispose();
  }
  await expectClickCount(playwright, SPEC, address, doomed.id, 3);
  await expectClickCount(playwright, SPEC, address, kept.id, 1);

  await page.goto('/admin/');
  const totals = page.getByLabel('Totals');
  const before = await summaryFromApi(playwright);
  // The statistics endpoint counts the same links and clicks as the list.
  expect(await totalsFromStats(playwright)).toEqual({
    totalLinks: before.allLinks,
    totalClicks: before.allClicks,
  });
  await expect(totals).toContainText(`${en.format(before.allLinks)}links`);
  await expect(totals).toContainText(`${en.format(before.allClicks)}clicks in total`);
  await expectNoViolations(page);

  // Delete one seeded link in the browser.
  await page.goto(`/admin/?q=${id}-1`);
  await page.getByRole('button', { name: `Delete ${id}-1` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /deleted\.$/ })).toBeVisible();

  const after = await summaryFromApi(playwright);
  expect(await totalsFromStats(playwright)).toEqual({
    totalLinks: after.allLinks,
    totalClicks: after.allClicks,
  });
  expect(after.allLinks).toBe(before.allLinks - 1);
  // The three clicks of the deleted link go with it; the other link keeps its click.
  expect(after.allClicks).toBe(before.allClicks - 3);
  // The header shows what the server now says: refetched, not adjusted in the browser.
  await expect(totals).toContainText(`${en.format(after.allLinks)}links`);
  await expect(totals).toContainText(`${en.format(after.allClicks)}clicks in total`);
  expect(seeded).toHaveLength(2);
});
