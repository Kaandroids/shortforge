import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createKey, createUser, meStatus, runAddress, signInAs, type TestUser } from './users.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// An address of its own for this file and run. Every test has a user of its own, so no test
// depends on another's password or sign-in counter.
const address = runAddress(7);
test.use({ extraHTTPHeaders: { 'X-Forwarded-For': address } });

async function expectNoViolations(page: Page): Promise<void> {
  // A dialog fades in: its colours are measured only once every transition has ended.
  await page.evaluate(
    `Promise.allSettled(document.getAnimations()
      .filter((a) => a.effect.getComputedTiming().iterations !== Infinity)
      .map((a) => a.finished)).then(() => true)`,
  );
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(' | ')}`,
    ),
  ).toEqual([]);
}

/** Signs the browser in through the sign-in screen and lands on the Account screen. */
async function openAccount(page: Page, user: TestUser): Promise<void> {
  await page.goto('/admin/login?next=%2Faccount');
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
}

const passwordPanel = (page: Page) => page.getByRole('region', { name: 'Change password' });
const keysPanel = (page: Page) => page.getByRole('region', { name: 'API keys' });

test('Account is in the navigation and the user menu', async ({ page, playwright }) => {
  const user = await createUser(playwright, address);
  await openAccount(page, user);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Account' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: user.username }).click();
  await page.getByRole('menuitem', { name: 'Account' }).click();
  await expect(page).toHaveURL(/\/admin\/account$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
});

test('change the password: this session stays, the others end, the keys are kept', async ({
  page,
  playwright,
}) => {
  const user = await createUser(playwright, address);
  const other = await signInAs(playwright, address, user);
  const key = await createKey(other, user);
  await openAccount(page, user);
  await expectNoViolations(page);

  const form = passwordPanel(page);
  await expect(
    form.getByRole('checkbox', { name: /Also revoke all my API keys/ }),
  ).not.toBeChecked();
  const newPassword = `new-${user.password}`;
  await form.getByLabel('Current password').fill(user.password);
  await form.getByLabel(/^New password/).fill(newPassword);
  await form.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Your password was changed. Your other sessions were signed out; your API keys were kept.',
  );

  // The browser's own session carries on, with its rotated cookie.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
  expect(await meStatus(playwright, address, { context: other })).toBe(401);
  expect(await meStatus(playwright, address, { key })).toBe(200);
  const fresh = await signInAs(playwright, address, { ...user, password: newPassword });
  expect(await meStatus(playwright, address, { context: fresh })).toBe(200);
  await Promise.all([other.dispose(), fresh.dispose()]);
});

test('change the password and revoke all keys', async ({ page, playwright }) => {
  const user = await createUser(playwright, address);
  const other = await signInAs(playwright, address, user);
  const key = await createKey(other, user);
  await openAccount(page, user);
  const form = passwordPanel(page);
  await form.getByLabel('Current password').fill(user.password);
  await form.getByLabel(/^New password/).fill(`new-${user.password}`);
  await form.getByRole('checkbox', { name: /Also revoke all my API keys/ }).check();
  await form.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('status').first()).toHaveText(
    'Your password was changed. Your other sessions were signed out; your API keys were revoked.',
  );
  expect(await meStatus(playwright, address, { key })).toBe(401);
  await expect(keysPanel(page).getByText(/^Revoked /)).toBeVisible();
  await other.dispose();
});

test('a wrong current password and a short new one show beside their fields', async ({
  page,
  playwright,
}) => {
  const user = await createUser(playwright, address);
  await openAccount(page, user);
  const form = passwordPanel(page);
  await form.getByLabel('Current password').fill('not-the-password');
  await form.getByLabel(/^New password/).fill('short');
  await form.getByRole('button', { name: 'Change password' }).click();
  await expect(form.getByText('Use 12 to 128 characters')).toBeVisible();
  await expect(form.getByLabel(/^New password/)).toBeFocused();

  await form.getByLabel(/^New password/).fill(`new-${user.password}`);
  await form.getByRole('button', { name: 'Change password' }).click();
  await expect(form.getByText('The current password is wrong')).toBeVisible();
  await expect(form.getByLabel('Current password')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Current password')).toBeFocused();
  await expectNoViolations(page);
});

test('create a key: shown once, copied, listed, usable, then revoked after a confirmation', async ({
  page,
  playwright,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const user = await createUser(playwright, address);
  await openAccount(page, user);
  const panel = keysPanel(page);
  await expect(panel.getByText('No API keys yet.')).toBeVisible();
  await expectNoViolations(page);

  await panel.getByLabel(/^Name/).fill('Uptime monitor');
  await panel.getByLabel(/^Your password/).fill(user.password);
  await panel.getByRole('button', { name: 'Create key' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your new API key' });
  await expect(dialog).toBeVisible();
  const key = (await dialog.getByLabel('The new API key').innerText()).trim();
  expect(key).toMatch(/^sf_[A-Za-z0-9_-]{43}$/);
  await expect(dialog.getByText('shown only once', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: '✓ Copied' })).toBeVisible();
  expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe(key);
  await expectNoViolations(page);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();

  // The key is gone from the page, and from the list after a reload; only its prefix remains.
  await expect(page.getByText(key)).toHaveCount(0);
  const row = panel.getByRole('row').filter({ hasText: 'Uptime monitor' });
  await expect(row.getByText(`${key.slice(0, 8)}…`)).toBeVisible();
  await expect(row.getByText('Never')).toBeVisible();
  await page.reload();
  await expect(row).toBeVisible();
  await expect(page.getByText(key)).toHaveCount(0);
  expect(await meStatus(playwright, address, { key })).toBe(200);

  // Cancel keeps the key; the confirmation revokes it.
  const revoke = row.getByRole('button', { name: 'Revoke the key Uptime monitor' });
  await revoke.click();
  const confirm = page.getByRole('dialog', { name: 'Revoke "Uptime monitor"?' });
  await expect(confirm).toBeVisible();
  await expectNoViolations(page);
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();
  expect(await meStatus(playwright, address, { key })).toBe(200);
  await revoke.click();
  await confirm.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByRole('status')).toHaveText('The key Uptime monitor was revoked.');
  await expect(row.getByText(/^Revoked /)).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  expect(await meStatus(playwright, address, { key })).toBe(401);
  await expectNoViolations(page);
});

test('creating a key with a wrong password shows the error beside the field', async ({
  page,
  playwright,
}) => {
  const user = await createUser(playwright, address);
  await openAccount(page, user);
  const panel = keysPanel(page);
  await panel.getByLabel(/^Name/).fill('Backup');
  await panel.getByLabel(/^Your password/).fill('not-the-password');
  await panel.getByRole('button', { name: 'Create key' }).click();
  await expect(panel.getByText('The current password is wrong')).toBeVisible();
  await expect(panel.getByLabel(/^Your password/)).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
