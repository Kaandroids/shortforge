import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const me = {
  id: '3f0c7d3e-5b0a-4a52-9a41-0e6a3f6e8a11',
  username: 'alice',
  createdAt: '2026-11-01T10:00:00.000Z',
  lastLoginAt: null,
};

/** Answers `GET /api/v1/me` as a signed-in user: no user exists before setup, so the sign-in cannot run yet. */
async function signedInAs(page: Page): Promise<void> {
  await page.route('**/api/v1/me', (route) => route.fulfill({ json: me }));
}

function cspViolations(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  return problems;
}

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
}

// An address of its own per run, in the documentation range 2001:db8::/32, so that the failed
// sign-in here shares no sign-in limit with other specs or earlier runs.
const runAddress = `2001:db8:${randomBytes(2).toString('hex')}::1`;
test.use({ extraHTTPHeaders: { 'X-Forwarded-For': runAddress } });

test.describe('signed out', () => {
  test('/admin leads to the sign-in page, which renders outside the shell', async ({ page }) => {
    const problems = cspViolations(page);
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Shortforge' })).toBeVisible();
    await expect(page.getByLabel('Username')).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('banner')).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page).toHaveTitle('Sign in · Shortforge');
    expect(problems).toEqual([]);
  });

  test('another route is kept in the address for after sign-in, with no notice', async ({
    page,
  }) => {
    await page.goto('/admin/tools');
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Ftools$/);
    await expect(page.getByRole('status')).toHaveCount(0);
  });

  test('a wrong password shows one error and keeps the username', async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByLabel('Username').fill('nobody');
    await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Invalid username or password');
    await expect(page.getByLabel('Username')).toHaveValue('nobody');
  });

  test('the sign-in page has no accessibility violation', async ({ page }) => {
    await page.goto('/admin/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoViolations(page);
  });

  test('the sign-in page has no accessibility violation in the dark scheme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/admin/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoViolations(page);
  });
});

test.describe('the shell, behind the redirect', () => {
  test('shows the layout, the navigation and the user menu', async ({ page }) => {
    const problems = cspViolations(page);
    await signedInAs(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link')).toHaveText(['Links', 'Tools']);
    await expect(nav.getByRole('link', { name: 'Links' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Shortforge' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'alice' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('Link management is not available yet.');
    await expect(page).toHaveTitle('Links · Shortforge');
    expect(problems).toEqual([]);
  });

  test('moves between Links and Tools', async ({ page }) => {
    await signedInAs(page);
    await page.goto('/admin');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Tools' })
      .click();
    await expect(page).toHaveURL(/\/admin\/tools$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Tools' })).toBeFocused();
    await expect(page).toHaveTitle('Tools · Shortforge');
  });

  test('the skip link is the first stop and moves focus to the content', async ({ page }) => {
    await signedInAs(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#content')).toBeFocused();
  });

  test('the user menu opens and closes with the keyboard', async ({ page }) => {
    await signedInAs(page);
    await page.goto('/admin');
    const button = page.getByRole('button', { name: 'alice' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByText('Signed in as alice')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
    // Focus is inside the menu: the arrow keys move between its items.
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('an unknown admin route shows "Page not found" inside the shell', async ({ page }) => {
    await signedInAs(page);
    const response = await page.goto('/admin/no/such/page');
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  });

  test('Sign out sends DELETE /api/v1/session and shows the sign-in page with the notice', async ({
    page,
  }) => {
    await signedInAs(page);
    let method = '';
    await page.route('**/api/v1/session', (route) => {
      method = route.request().method();
      return route.fulfill({ status: 204 });
    });
    await page.goto('/admin');
    await page.getByRole('button', { name: 'alice' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole('status')).toHaveText('Logged out successfully');
    expect(method).toBe('DELETE');
  });

  test('has no accessibility violation in the light scheme', async ({ page }) => {
    await signedInAs(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
    await expectNoViolations(page);
  });

  test('has no accessibility violation in the dark scheme, with no flash of the light one', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await signedInAs(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
    await expectNoViolations(page);
  });

  test('has no accessibility violation with the user menu open', async ({ page }) => {
    await signedInAs(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'alice' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    // Wait for the fade-in: axe would measure the contrast of half-transparent text.
    await expect(menu).toHaveCSS('opacity', '1');
    await expectNoViolations(page);
  });

  test('has no accessibility violation on a small screen with the navigation open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await signedInAs(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expectNoViolations(page);
  });
});

test('unknown /api/v1 paths still answer Problem Details', async ({ request }) => {
  const response = await request.get('/api/v1/admin/users');
  expect(response.status()).toBe(404);
  expect(response.headers()['content-type']).toContain('application/problem+json');
});

test('GET /api/v1/site answers the public facts of the site', async ({ request }) => {
  const response = await request.get('/api/v1/site');
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ siteName: 'Shortforge', siteTimezone: 'UTC' });
});
