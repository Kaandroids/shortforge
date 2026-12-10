import { expect, test } from '@playwright/test';

test('the admin start page shows the heading', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Shortforge' })).toBeVisible();
  await expect(page.getByText('Self-hostable URL shortener')).toBeVisible();
});
