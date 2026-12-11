import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminPassword, adminUsername } from './admin.js';
import { adminStorageState } from './session.js';
import {
  baseURL,
  createKey,
  createUser,
  freshUsername,
  meStatus,
  runAddress,
  signInAs,
  type TestUser,
} from './users.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// The e2e admin's session from the `auth` project, and an address of its own for this file.
const address = runAddress(6);
test.use({ storageState: adminStorageState, extraHTTPHeaders: { 'X-Forwarded-For': address } });

// The users that the tests act on, created once per worker with the admin's password, so that the
// admin's own attempts stay few. Each test has its own.
let pool: { taken: TestUser; actor: TestUser; reset: TestUser; keep: TestUser; del: TestUser };
test.beforeAll(async ({ playwright }) => {
  // One after the other: a password check counts as an attempt until it succeeds, and ten at
  // once from all workers would use up the admin's limit.
  const made: TestUser[] = [];
  for (let n = 0; n < 5; n += 1) made.push(await createUser(playwright, address));
  const [taken, actor, reset, keep, del] = made;
  if (!taken || !actor || !reset || !keep || !del) throw new Error('no test users');
  pool = { taken, actor, reset, keep, del };
});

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

/** Goes through the pages of the list until the user's row is shown. */
async function rowOf(page: Page, username: string): Promise<Locator> {
  // The cell holds the name, and "You" next to it on your own row.
  const name = new RegExp(`^${username}( You)?$`);
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name }) });
  for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
    // Only the loaded table has column headers; until then the list shows placeholders.
    await expect(page.getByRole('columnheader', { name: 'Username' })).toBeVisible();
    if ((await row.count()) > 0) return row;
    const next = page.getByRole('button', { name: 'Next page' });
    if (await next.isDisabled()) break;
    await next.click();
  }
  throw new Error(`the list has no row for ${username}`);
}

async function openUsers(page: Page): Promise<void> {
  await page.goto('/admin/users');
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
}

test('add a user with your own password; the new user can sign in', async ({
  page,
  playwright,
}) => {
  await openUsers(page);
  const username = freshUsername();
  const password = `pw-${username}-secret`;
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add user' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Username').fill(username);
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByLabel('Your password').fill(adminPassword);
  await dialog.getByRole('button', { name: 'Add user' }).click();
  await expect(page.getByRole('status')).toHaveText(`The user ${username} was added.`);
  await expect(dialog).toBeHidden();
  await expect(await rowOf(page, username)).toBeVisible();
  const signedIn = await signInAs(playwright, address, { username, password });
  await signedIn.dispose();
});

test('a taken username and a wrong own password show beside their fields', async ({
  browser,
  playwright,
}) => {
  // A user of its own does this: a wrong password stays counted against the one who typed it, and
  // the e2e admin's few attempts are kept for the specs that need its session.
  const other = pool.taken;
  const actorSession = await signInAs(playwright, address, pool.actor);
  const context = await browser.newContext({
    baseURL,
    storageState: await actorSession.storageState(),
    extraHTTPHeaders: { 'X-Forwarded-For': address },
  });
  const page = await context.newPage();
  await openUsers(page);
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add user' });
  await dialog.getByLabel('Username').fill(other.username.toUpperCase());
  await dialog.getByLabel('Password', { exact: true }).fill('another-long-password');
  await dialog.getByLabel('Your password').fill(pool.actor.password);
  await dialog.getByRole('button', { name: 'Add user' }).click();
  await expect(dialog.getByText('This username is already taken')).toBeVisible();
  await expect(dialog.getByLabel('Username')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByLabel('Username')).toBeFocused();

  await dialog.getByLabel('Username').fill(freshUsername());
  await dialog.getByLabel('Your password').fill('not-the-admin-password');
  await dialog.getByRole('button', { name: 'Add user' }).click();
  await expect(dialog.getByText('The current password is wrong')).toBeVisible();
  await expect(dialog.getByLabel('Your password')).toBeFocused();
  await expectNoViolations(page);
  await context.close();
  await actorSession.dispose();
});

test('reset a password: their session and key end, the new password works', async ({
  page,
  playwright,
}) => {
  const user = pool.reset;
  const session = await signInAs(playwright, address, user);
  const key = await createKey(session, user);
  expect(await meStatus(playwright, address, { context: session })).toBe(200);
  expect(await meStatus(playwright, address, { key })).toBe(200);

  await openUsers(page);
  await (
    await rowOf(page, user.username)
  )
    .getByRole('button', { name: `Reset password for ${user.username}` })
    .click();
  const dialog = page.getByRole('dialog', { name: `Reset password for ${user.username}` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Also revoke their API keys' })).toBeChecked();
  await expectNoViolations(page);
  const newPassword = `new-${user.password}`;
  await dialog.getByLabel(`New password for ${user.username}`).fill(newPassword);
  await dialog.getByLabel('Your password').fill(adminPassword);
  await dialog.getByRole('button', { name: 'Reset password' }).click();
  await expect(page.getByRole('status')).toHaveText(
    `The password of ${user.username} was reset. Their sessions were signed out and their API keys revoked.`,
  );
  await expect(dialog).toBeHidden();

  expect(await meStatus(playwright, address, { context: session })).toBe(401);
  expect(await meStatus(playwright, address, { key })).toBe(401);
  const fresh = await signInAs(playwright, address, { ...user, password: newPassword });
  expect(await meStatus(playwright, address, { context: fresh })).toBe(200);
  await Promise.all([session.dispose(), fresh.dispose()]);
});

test('reset a password and keep their API keys', async ({ page, playwright }) => {
  const user = pool.keep;
  const session = await signInAs(playwright, address, user);
  const key = await createKey(session, user);
  await openUsers(page);
  await (
    await rowOf(page, user.username)
  )
    .getByRole('button', { name: `Reset password for ${user.username}` })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Also revoke their API keys' }).uncheck();
  await dialog.getByLabel(`New password for ${user.username}`).fill(`new-${user.password}`);
  await dialog.getByLabel('Your password').fill(adminPassword);
  await dialog.getByRole('button', { name: 'Reset password' }).click();
  await expect(page.getByRole('status')).toContainText('their API keys kept');
  expect(await meStatus(playwright, address, { context: session })).toBe(401);
  expect(await meStatus(playwright, address, { key })).toBe(200);
  await session.dispose();
});

test('delete a user after the confirmation', async ({ page, playwright }) => {
  const user = pool.del;
  const session = await signInAs(playwright, address, user);
  await openUsers(page);
  await (
    await rowOf(page, user.username)
  )
    .getByRole('button', { name: `Delete ${user.username}` })
    .click();
  const dialog = page.getByRole('alertdialog', { name: `Delete user ${user.username}?` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(`${user.username}'s links stay, without a creator`)).toBeVisible();
  await expectNoViolations(page);
  // Cancel keeps the user.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await meStatus(playwright, address, { context: session })).toBe(200);

  await (
    await rowOf(page, user.username)
  )
    .getByRole('button', { name: `Delete ${user.username}` })
    .click();
  await dialog.getByLabel('Your password').fill(adminPassword);
  await dialog.getByRole('button', { name: 'Delete user' }).click();
  await expect(page.getByRole('status')).toHaveText(`The user ${user.username} was deleted.`);
  await expect(page.getByText(user.username, { exact: true })).toHaveCount(0);
  expect(await meStatus(playwright, address, { context: session })).toBe(401);
  await session.dispose();
});

test('your own row offers no Reset or Delete, and the list has no accessibility violation', async ({
  page,
}) => {
  await openUsers(page);
  const own = await rowOf(page, adminUsername);
  await expect(own.getByText('You', { exact: true })).toBeVisible();
  await expect(own.getByRole('button')).toHaveCount(0);
  await expect(
    own.getByRole('link', { name: 'Change your password on the Account screen' }),
  ).toHaveAttribute('href', '/admin/account');
  await expectNoViolations(page);
});

test('the add dialog has no accessibility violation and returns focus on Escape', async ({
  page,
}) => {
  await openUsers(page);
  const trigger = page.getByRole('button', { name: 'Add user' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Add user' });
  await expect(dialog.getByLabel('Username')).toBeFocused();
  await expectNoViolations(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
