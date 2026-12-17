import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { renderUnavailablePage } from '../src/server/redirect/pages.js';
import { token } from './links.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
}

function watchPolicy(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/content security policy|refused to/i.test(message.text())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  return problems;
}

test('an unknown short URL shows the 404 page and its link leads to the admin app', async ({
  page,
}) => {
  const problems = watchPolicy(page);
  const keyword = `${token()}-missing`;
  const response = await page.goto(`/${keyword}`);
  expect(response?.status()).toBe(404);
  expect(response?.headers()['cache-control']).toBe('no-store');
  await expect(page).toHaveTitle('Link not found');
  await expect(page.getByRole('heading', { level: 1, name: 'Link not found' })).toBeVisible();
  await expect(page.getByText('This short link does not exist, or it was removed.')).toBeVisible();
  // Nothing of the request is on the page, not even its id.
  expect(await page.content()).not.toContain(keyword);
  expect(await page.content()).not.toContain(response?.headers()['x-request-id'] ?? 'no-id');
  expect(problems).toEqual([]);

  await page.getByRole('link', { name: 'Go to the home page' }).click();
  await expect(page).toHaveURL(/\/admin(\/|$)/);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the 404 page has no accessibility violations in the ${scheme} colour scheme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const response = await page.goto(`/${token()}-missing`);
    expect(response?.status()).toBe(404);
    await expectNoViolations(page);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the 503 page, rendered through route.fulfill under the server's policy, has no accessibility violations in the ${scheme} colour scheme`, async ({
    page,
  }) => {
    const problems = watchPolicy(page);
    await page.emulateMedia({ colorScheme: scheme });
    // The server's own policy, taken from a real answer of a public path.
    const real = await page.request.get(`/${token()}-missing`);
    const policy = real.headers()['content-security-policy'] ?? '';
    expect(policy).toContain("default-src 'self'");
    const id = '3a9e4c71-2b6d-4f08-8e15-d0c2a7b94f63';
    await page.route('**/temporarily-down', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' },
        body: renderUnavailablePage(id),
      }),
    );
    const response = await page.goto('/temporarily-down');
    expect(response?.status()).toBe(503);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Temporarily unavailable' }),
    ).toBeVisible();
    await expect(page.locator('code')).toHaveText(id);
    await expectNoViolations(page);
    expect(problems).toEqual([]);
  });
}
