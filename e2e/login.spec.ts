import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { adminUsername } from './admin.js';
import { failOnLimit } from './session.js';
import { createUser, type TestUser } from './users.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// An address of the documentation range 2001:db8::/32 of its own per run, so that this file shares
// no sign-in limit with other specs or earlier runs. The test of the limit has another one.
const group = (): string => randomBytes(2).toString('hex');
const runAddress = `2001:db8:1:${group()}::3`;
test.use({ extraHTTPHeaders: { 'X-Forwarded-For': runAddress } });

// A name that is no user's: a failed attempt must not count against the first user's own limit.
const unknownName = (): string => `nobody-${group()}${group()}`;

const usernameField = (page: Page) => page.getByLabel('Username');
const passwordField = (page: Page) => page.getByLabel('Password', { exact: true });
const signInButton = (page: Page) => page.getByRole('button', { name: 'Sign in' });

async function signIn(page: Page, user: TestUser): Promise<void> {
  await usernameField(page).fill(user.username);
  await passwordField(page).fill(user.password);
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/session'),
    ),
    signInButton(page).click(),
  ]);
  failOnLimit(response.status());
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

// The users of the tests that sign in, created once per worker.
let users: TestUser[] = [];
test.beforeAll(async ({ playwright }) => {
  // One after the other, so that few password checks of the admin are in flight at once.
  users = [];
  for (let n = 0; n < 3; n += 1) users.push(await createUser(playwright, runAddress));
});

// Every test that signs in has a user of its own, so that no test depends on another's password or
// sign-in counter, and the e2e admin's limit of ten stays for the specs that reuse its session.
test('a signed-out visit leads to sign-in and, after it, back to the requested page', async ({
  page,
}) => {
  const user = users[0] as TestUser;
  await page.goto('/admin/tools');
  await expect(page).toHaveURL(/\/admin\/login\?next=%2Ftools$/);
  // Visiting a page nobody was signed in on shows no "session ended" notice.
  await expect(page.getByRole('status')).toHaveCount(0);
  let posted: unknown;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/session')) {
      posted = { type: request.headers()['content-type'], body: request.postDataJSON() as unknown };
    }
  });
  await signIn(page, user);
  await expect(page).toHaveURL(/\/admin\/tools$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Tools' })).toBeVisible();
  // The form sent JSON and no page post.
  expect(posted).toEqual({
    type: 'application/json',
    body: user,
  });
});

test('a next address that leaves the site lands on the start page', async ({ page }) => {
  const user = users[1] as TestUser;
  await page.goto('/admin/login?next=%2F%2Fevil.example%2Fx');
  await signIn(page, user);
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
});

test('the user menu shows the signed-in user and Sign out shows the notice', async ({ page }) => {
  const user = users[2] as TestUser;
  await page.goto('/admin/login');
  await signIn(page, user);
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
  await page.getByRole('button', { name: user.username }).click();
  await expect(page.getByText(`Signed in as ${user.username}`)).toBeVisible();
  const deleted = page.waitForRequest(
    (request) => request.method() === 'DELETE' && request.url().endsWith('/api/v1/session'),
  );
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await deleted;
  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByRole('status')).toHaveText('Logged out successfully');

  // A reload does not repeat the notice, and the session is gone.
  await page.reload();
  await expect(usernameField(page)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login$/);
});

test('wrong credentials show one error, keep the username and focus the password', async ({
  page,
}) => {
  await page.goto('/admin/login');
  const name = unknownName();
  await usernameField(page).fill(name);
  await passwordField(page).fill('not-the-right-password');
  await signInButton(page).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password');
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(usernameField(page)).toHaveValue(name);
  await expect(passwordField(page)).toHaveValue('');
  await expect(passwordField(page)).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/login$/);
});

test('empty fields are refused in the browser with an error beside each field', async ({
  page,
}) => {
  await page.goto('/admin/login');
  let posted = false;
  await page.route('**/api/v1/session', (route) => {
    posted = true;
    return route.continue();
  });
  await signInButton(page).click();
  await expect(page.getByText('Enter your username')).toBeVisible();
  await expect(page.getByText('Enter your password')).toBeVisible();
  await expect(usernameField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(passwordField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(usernameField(page)).toBeFocused();
  expect(posted).toBe(false);
});

test('the form is usable with the keyboard alone', async ({ page }) => {
  await page.goto('/admin/login');
  // The answer is refused: this test needs no session, only proof that Enter sends the form.
  const sent: unknown[] = [];
  await page.route('**/api/v1/session', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({
      status: 401,
      contentType: 'application/problem+json',
      json: {
        type: 'urn:shortforge:problem:unauthenticated',
        title: 'Invalid username or password',
        status: 401,
        detail: 'Invalid username or password.',
        requestId: 'e2e',
      },
    });
  });
  await usernameField(page).focus();
  await page.keyboard.type('keyboard-user');
  await page.keyboard.press('Tab');
  await expect(passwordField(page)).toBeFocused();
  await page.keyboard.type('keyboard-password');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password');
  expect(sent).toEqual([{ username: 'keyboard-user', password: 'keyboard-password' }]);
});

test('an unreachable server shows the network error and keeps the fields', async ({ page }) => {
  await page.goto('/admin/login');
  await page.route('**/api/v1/session', (route) => route.abort());
  await usernameField(page).fill(adminUsername);
  await passwordField(page).fill('some-password');
  await signInButton(page).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The server cannot be reached');
  await expect(passwordField(page)).toHaveValue('some-password');
});

test('a busy server (503) shows its answer and keeps the fields', async ({ page }) => {
  await page.goto('/admin/login');
  await page.route('**/api/v1/session', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      json: {
        type: 'urn:shortforge:problem:unavailable',
        title: 'Service unavailable',
        status: 503,
        detail: 'Too many sign-ins are being checked; try again in a moment.',
        requestId: 'e2e',
      },
    }),
  );
  await usernameField(page).fill(adminUsername);
  await passwordField(page).fill('some-password');
  await signInButton(page).click();
  await expect(page.getByRole('alert')).toContainText('Too many sign-ins are being checked');
  await expect(passwordField(page)).toHaveValue('some-password');
});

test('the sign-in screen has no accessibility violation', async ({ page }) => {
  await page.goto('/admin/login');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectNoViolations(page);
});

test('the sign-in screen has no accessibility violation with an error and with field errors', async ({
  page,
}) => {
  await page.goto('/admin/login');
  await signInButton(page).click();
  await expect(page.getByText('Enter your username')).toBeVisible();
  await expectNoViolations(page);
  await usernameField(page).fill(unknownName());
  await passwordField(page).fill('not-the-right-password');
  await signInButton(page).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expectNoViolations(page);
});

test.describe('the sign-in limit', () => {
  // An address of its own, new for every run.
  const limitedAddress = `2001:db8:2:${group()}::4`;
  test.use({ extraHTTPHeaders: { 'X-Forwarded-For': limitedAddress } });

  test('the 11th wrong attempt shows the time to wait', async ({ page }) => {
    // Ten failed attempts, with names that are not the admin's, so its own counter stays low.
    for (let i = 0; i < 10; i += 1) {
      const response = await page.request.post('/api/v1/session', {
        data: { username: `nobody-${group()}-${i}`, password: 'not-a-password' },
      });
      expect(response.status()).toBe(401);
    }
    await page.goto('/admin/login');
    await usernameField(page).fill(`nobody-${group()}`);
    await passwordField(page).fill('not-a-password');
    await signInButton(page).click();
    await expect(page.getByRole('alert')).toHaveText(
      /^Too many attempts\. Try again in (1 minute|\d+ minutes)\.$/,
    );
    await expect(passwordField(page)).toHaveValue('');
    await expectNoViolations(page);
  });
});
