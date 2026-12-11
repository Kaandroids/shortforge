import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminStorageState } from './session.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// The session of the one sign-in of the run (the auth project), so that this spec spends none of
// the admin's sign-in limit. An address of its own per run, in the range 2001:db8:5::/48.
const runAddress = `2001:db8:5:${randomBytes(2).toString('hex')}::1`;
test.use({ storageState: adminStorageState, extraHTTPHeaders: { 'X-Forwarded-For': runAddress } });
// The steps change the one site name, so they run in order.
test.describe.configure({ mode: 'serial' });

test('About shows the version, the YOURLS credit and the third-party list', async ({ page }) => {
  await page.goto('/admin');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'About' }).click();
  await expect(page).toHaveURL(/\/admin\/about$/);
  await expect(page.getByRole('heading', { level: 1, name: 'About' })).toBeFocused();
  await expect(page.getByText(/^\d+\.\d+\.\d+/).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'YOURLS' })).toHaveAttribute(
    'href',
    'https://yourls.org',
  );
  await expect(page.getByText('independent rewrite of')).toBeVisible();
  // The image lists every production package, direct and transitive.
  const list = page.getByRole('region', { name: 'Third-party packages' });
  await expect(list.getByRole('link', { name: 'fastify', exact: true })).toBeVisible();
  expect(await list.getByRole('row').count()).toBeGreaterThan(50);
});

test('About has no accessibility violation', async ({ page }) => {
  await page.goto('/admin/about');
  await expect(page.getByRole('region', { name: 'Third-party packages' })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
});

test('changing the site name shows it in the header and in GET /api/v1/site', async ({ page }) => {
  await page.goto('/admin/about');
  const field = page.getByRole('textbox', { name: 'Site name' });
  const original = await field.inputValue();
  try {
    await field.fill('');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Use 1 to 64 characters')).toBeVisible();

    await field.fill('  My links  ');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toHaveText('The site name was saved.');
    await expect(page.getByRole('banner').getByRole('link', { name: 'My links' })).toBeVisible();
    await expect(page).toHaveTitle('About · My links');
    const site = await page.request.get('/api/v1/site');
    expect(await site.json()).toMatchObject({ siteName: 'My links' });
    // The name is stored, not only held by the page.
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Site name' })).toHaveValue('My links');
  } finally {
    const restored = await page.request.patch('/api/v1/site', {
      data: { siteName: original },
      headers: { Origin: new URL(page.url()).origin },
    });
    expect(restored.status()).toBe(200);
  }
});
