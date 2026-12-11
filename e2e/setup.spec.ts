import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// The first user of the test installation.
const username = 'e2e-admin';

// An address of its own per run, so that the setup limit of 10 attempts is not shared.
const runAddress = `2001:db8:${randomBytes(2).toString('hex')}::2`;
test.use({ extraHTTPHeaders: { 'X-Forwarded-For': runAddress } });

// The steps share one installation and one token: they run in order, and a step that fails
// stops the rest.
test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ request }) => {
  const status = await request.get('/api/v1/setup');
  const { required } = (await status.json()) as { required: boolean };
  // A second run on the same database finds setup done.
  test.skip(!required, 'setup is already done on this database');
});

test('/admin leads to the setup screen, which renders outside the shell', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) problems.push(message.text());
  });
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/setup$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Set up Shortforge' })).toBeVisible();
  await expect(page).toHaveTitle('First-run setup · Shortforge');
  await expect(page.getByRole('banner')).toHaveCount(0);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByRole('note')).toContainText('grep setup.token');
  for (const label of ['Setup token', 'Site name', 'Username']) {
    await expect(page.getByLabel(label)).toBeVisible();
  }
  await expect(page.getByLabel(/^Password/)).toBeVisible();
  await expect(page.getByLabel('Repeat password')).toBeVisible();
  expect(problems).toEqual([]);
  // The server redirect covers every page of the admin area.
  await page.goto('/admin/users');
  await expect(page).toHaveURL(/\/admin\/setup$/);
});

test('the setup screen has no accessibility violation', async ({ page }) => {
  await page.goto('/admin/setup');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
});

test('the form is usable with the keyboard alone', async ({ page }) => {
  await page.goto('/admin/setup');
  await page.getByLabel('Setup token').focus();
  await page.keyboard.type('abc');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Site name')).toBeFocused();
  await expect(page.getByLabel('Setup token')).toHaveValue('abc');
});

test('a password that differs from its repeat is refused in the browser', async ({ page }) => {
  await page.goto('/admin/setup');
  let posted = false;
  await page.route('**/api/v1/setup', (route) => {
    if (route.request().method() === 'POST') posted = true;
    return route.continue();
  });
  await page.getByLabel('Setup token').fill('any-token');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel(/^Password/).fill('a-long-enough-password');
  await page.getByLabel('Repeat password').fill('a-long-enough-passwore');
  await page.getByRole('button', { name: 'Create account and continue' }).click();
  const repeat = page.getByLabel('Repeat password');
  await expect(repeat).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('The passwords do not match')).toBeVisible();
  expect(posted).toBe(false);
});

test('a short username and password show their errors beside the fields', async ({ page }) => {
  await page.goto('/admin/setup');
  await page.getByLabel('Setup token').fill('any-token');
  await page.getByLabel('Username').fill('al');
  await page.getByLabel(/^Password/).fill('short');
  await page.getByLabel('Repeat password').fill('short');
  await page.getByRole('button', { name: 'Create account and continue' }).click();
  await expect(page.getByLabel('Username')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel(/^Password/)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Use 12 to 128 characters')).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveValue('al');
});

test('a wrong token shows "Setup token invalid" and keeps the other fields', async ({ page }) => {
  await page.goto('/admin/setup');
  await page.getByLabel('Setup token').fill('this-is-not-the-token');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel(/^Password/).fill('a-long-enough-password');
  await page.getByLabel('Repeat password').fill('a-long-enough-password');
  await page.getByRole('button', { name: 'Create account and continue' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Setup token invalid');
  await expect(alert).toContainText('Use the token from the server log');
  await expect(page.getByLabel('Setup token')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Username')).toHaveValue(username);
  await expect(page).toHaveURL(/\/admin\/setup$/);
});

test('the right token creates the first user, lands on sign-in, and the user signs in', async ({
  page,
}) => {
  const token = process.env['E2E_SETUP_TOKEN'] ?? '';
  const password = process.env['E2E_ADMIN_PASSWORD'] ?? '';
  expect(token, 'the setup token must be in E2E_SETUP_TOKEN or in the Compose logs').not.toBe('');

  await page.goto('/admin/setup');
  await page.getByLabel('Setup token').fill(token);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByLabel('Repeat password').fill(password);
  await page.getByRole('button', { name: 'Create account and continue' }).click();

  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByRole('status')).toHaveText('Setup complete. Sign in.');
  // The person is not signed in by setup.
  await expect(page.getByLabel('Username')).toBeVisible();

  // The setup screen is gone: it shows sign-in, and /admin no longer redirects to it.
  await page.goto('/admin/setup');
  await expect(page).toHaveURL(/\/admin\/login$/);
  const status = await page.request.get('/api/v1/setup');
  expect(await status.json()).toEqual({ required: false });

  await page.getByLabel('Username').fill(username);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(page.getByRole('button', { name: username })).toBeVisible();
});
