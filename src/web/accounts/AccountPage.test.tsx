import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/App.js';
import {
  alice,
  json,
  mockApi,
  noContent,
  problem,
  renderWithProviders,
  site,
  type Call,
} from '../test/render.js';

const FULL_KEY = `sf_${'Q'.repeat(43)}`;
const base = { 'GET /site': json(200, site), 'GET /me': json(200, alice) };

const keyOne = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Backup script',
  prefix: 'sf_k3Jd9',
  createdAt: '2026-11-10T08:00:00.000Z',
  lastUsedAt: '2026-12-11T03:00:00.000Z',
  revokedAt: null,
};
const keyTwo = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'CI pipeline',
  prefix: 'sf_Q8mWt',
  createdAt: '2026-12-01T14:22:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};
const keyOld = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Old laptop',
  prefix: 'sf_Zp81a',
  createdAt: '2026-11-02T11:30:00.000Z',
  lastUsedAt: null,
  revokedAt: '2026-11-15T09:00:00.000Z',
};
const keys = (...items: unknown[]) => json(200, { items });

const calls = (all: Call[], method: string, path: string) =>
  all.filter((call) => call.method === method && call.path === path);

type User = ReturnType<typeof userEvent.setup>;

const passwordForm = () => screen.getByRole('region', { name: 'Change password' });
const keysPanel = () => screen.getByRole('region', { name: 'API keys' });

async function fillPassword(user: User, current: string, next: string) {
  const form = within(passwordForm());
  if (current !== '') await user.type(form.getByLabelText('Current password'), current);
  if (next !== '') await user.type(form.getByLabelText(/^New password/), next);
}

async function openAccount(routes: Record<string, Parameters<typeof mockApi>[0][string]>) {
  const all = mockApi({ 'GET /me/api-keys': keys(), ...base, ...routes });
  const result = renderWithProviders(<AppRoutes />, '/account');
  await screen.findByRole('heading', { level: 1, name: 'Account' });
  return { calls: all, ...result };
}

describe('the account screen', () => {
  it('is in the navigation and the user menu, and sets the document title', async () => {
    const user = userEvent.setup();
    await openAccount({});
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Account' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(document.title).toBe('Account · My links');
    await user.click(screen.getByRole('button', { name: 'alice' }));
    expect(await screen.findByRole('menuitem', { name: 'Account' })).toBeTruthy();
  });

  it('offers no key mode, signature or passwordless call', async () => {
    await openAccount({ 'GET /me/api-keys': keys(keyOne) });
    const text = document.body.textContent;
    expect(text).not.toMatch(/signature/i);
    expect(text).not.toMatch(/passwordless/i);
  });
});

describe('changing the password', () => {
  it('shows labelled fields and the revoke box unchecked', async () => {
    await openAccount({});
    const form = within(passwordForm());
    expect(form.getByLabelText('Current password').getAttribute('autocomplete')).toBe(
      'current-password',
    );
    expect(form.getByLabelText(/^New password/).getAttribute('autocomplete')).toBe('new-password');
    const box = form.getByRole('checkbox', { name: /Also revoke all my API keys/ });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(form.getByText('Leave unticked to keep your keys working.')).toBeTruthy();
  });

  it('sends the current and the new password with revokeApiKeys false, then confirms', async () => {
    const user = userEvent.setup();
    const { calls: all } = await openAccount({ 'PATCH /me/password': noContent() });
    await fillPassword(user, 'old password here', 'a brand new password');
    await user.click(within(passwordForm()).getByRole('button', { name: 'Change password' }));
    const status = await screen.findByRole('status');
    expect(status.textContent).toBe(
      'Your password was changed. Your other sessions were signed out; your API keys were kept.',
    );
    expect(calls(all, 'PATCH', '/me/password')[0]?.body).toEqual({
      currentPassword: 'old password here',
      newPassword: 'a brand new password',
      revokeApiKeys: false,
    });
    // The fields are empty again.
    expect(screen.getByLabelText<HTMLInputElement>('Current password').value).toBe('');
  });

  it('sends revokeApiKeys true when ticked, says so, and reloads the key list', async () => {
    const user = userEvent.setup();
    const { calls: all } = await openAccount({
      'PATCH /me/password': noContent(),
      'GET /me/api-keys': keys(keyOne),
    });
    await fillPassword(user, 'old password here', 'a brand new password');
    await user.click(screen.getByRole('checkbox', { name: /Also revoke all my API keys/ }));
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() => {
      expect(
        screen.getByText(
          'Your password was changed. Your other sessions were signed out; your API keys were revoked.',
        ),
      ).toBeTruthy();
    });
    expect(calls(all, 'PATCH', '/me/password')[0]?.body).toMatchObject({ revokeApiKeys: true });
    await waitFor(() => {
      expect(calls(all, 'GET', '/me/api-keys').length).toBe(2);
    });
  });

  it('shows a wrong current password under its field and keeps the form', async () => {
    const user = userEvent.setup();
    await openAccount({
      'PATCH /me/password': problem(400, 'validation', 'Validation failed', {
        errors: [{ field: 'body.currentPassword', message: 'The current password is wrong' }],
      }),
    });
    await fillPassword(user, 'not the password', 'a brand new password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    const field = await screen.findByLabelText('Current password');
    await waitFor(() => {
      expect(field.getAttribute('aria-invalid')).toBe('true');
    });
    expect(screen.getByText('The current password is wrong')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>(/^New password/).value).toBe(
      'a brand new password',
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
  });

  it('shows the retry time of a 429', async () => {
    const user = userEvent.setup();
    await openAccount({
      'PATCH /me/password': problem(429, 'rate-limited', 'Too many requests', {
        retryAfter: 540,
      }),
    });
    await fillPassword(user, 'old password here', 'a brand new password');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again in 9 minutes.',
    );
  });

  it('checks both fields in the browser and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls: all } = await openAccount({});
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('Enter your current password')).toBeTruthy();
    expect(screen.getByText('Use 12 to 128 characters')).toBeTruthy();
    await fillPassword(user, 'old password here', 'short');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(calls(all, 'PATCH', '/me/password')).toHaveLength(0);
  });
});

describe('the API keys', () => {
  it('lists name, prefix, created, last used and the revoked state', async () => {
    await openAccount({ 'GET /me/api-keys': keys(keyOne, keyTwo, keyOld) });
    const table = await within(keysPanel()).findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Name', 'Key', 'Created', 'Last used', 'Actions']);
    expect(within(rows[1] as HTMLElement).getByText('Backup script')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('sf_k3Jd9…')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Never')).toBeTruthy();
    expect(within(rows[3] as HTMLElement).getByText('Revoked Nov 15, 2026')).toBeTruthy();
    expect(within(rows[3] as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole('button', { name: /Revoke/ })).toBeTruthy();
  });

  it('says so when there are no keys, and still offers to create one', async () => {
    await openAccount({ 'GET /me/api-keys': keys() });
    expect(await within(keysPanel()).findByText('No API keys yet.')).toBeTruthy();
    expect(within(keysPanel()).getByRole('button', { name: 'Create key' })).toBeTruthy();
  });

  it('shows a loading state, then an error without hiding the rest of the screen', async () => {
    await openAccount({ 'GET /me/api-keys': problem(500, 'server-error', 'Server error') });
    expect((await within(keysPanel()).findByRole('alert')).textContent).toBe(
      'The keys could not be loaded. Try again later.',
    );
    expect(screen.getByRole('button', { name: 'Change password' })).toBeTruthy();
  });

  describe('creating a key', () => {
    async function create(user: User) {
      const panel = within(keysPanel());
      await user.type(panel.getByLabelText(/^Name/), 'Uptime monitor');
      await user.type(panel.getByLabelText(/^Your password/), 'my own password');
      await user.click(panel.getByRole('button', { name: 'Create key' }));
    }
    const createdKey = {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Uptime monitor',
      prefix: FULL_KEY.slice(0, 8),
      createdAt: '2026-12-11T10:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
      key: FULL_KEY,
    };

    it('sends the name and the password, and shows the full key once in a dialog', async () => {
      const user = userEvent.setup();
      const { calls: all } = await openAccount({ 'POST /me/api-keys': json(201, createdKey) });
      await create(user);
      const dialog = await screen.findByRole('dialog', { name: 'Your new API key' });
      expect(within(dialog).getByText(FULL_KEY)).toBeTruthy();
      expect(within(dialog).getByText('Uptime monitor')).toBeTruthy();
      expect(within(dialog).getByText(/shown only once/)).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: 'Copy' })).toBeTruthy();
      expect(calls(all, 'POST', '/me/api-keys')[0]?.body).toEqual({
        name: 'Uptime monitor',
        currentPassword: 'my own password',
      });
      // The form is empty: the password is not kept.
      expect(screen.getByLabelText<HTMLInputElement>(/^Your password/).value).toBe('');
    });

    it('never holds the key in the query cache, and drops it when the dialog closes', async () => {
      const user = userEvent.setup();
      const { calls: all, queryClient } = await openAccount({
        'POST /me/api-keys': json(201, createdKey),
      });
      await create(user);
      const dialog = await screen.findByRole('dialog', { name: 'Your new API key' });
      // The list was read again; neither cache of the query client holds the key's value.
      await waitFor(() => {
        expect(calls(all, 'GET', '/me/api-keys').length).toBe(2);
      });
      expect(
        JSON.stringify(
          queryClient
            .getQueryCache()
            .getAll()
            .map((q) => q.state.data),
        ),
      ).not.toContain(FULL_KEY);
      await user.click(within(dialog).getByRole('button', { name: 'Done' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(document.body.textContent).not.toContain(FULL_KEY);
      await waitFor(() => {
        expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      });
      expect(
        JSON.stringify(
          queryClient
            .getQueryCache()
            .getAll()
            .map((q) => q.state.data),
        ),
      ).not.toContain(FULL_KEY);
    });

    it('closes with the close button and shows no key afterwards', async () => {
      const user = userEvent.setup();
      await openAccount({ 'POST /me/api-keys': json(201, createdKey) });
      await create(user);
      const dialog = await screen.findByRole('dialog', { name: 'Your new API key' });
      await user.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(document.body.textContent).not.toContain(FULL_KEY);
    });

    it('shows a wrong password under its field and opens no dialog', async () => {
      const user = userEvent.setup();
      await openAccount({
        'POST /me/api-keys': problem(400, 'validation', 'Validation failed', {
          errors: [{ field: 'body.currentPassword', message: 'The current password is wrong' }],
        }),
      });
      await create(user);
      expect(await screen.findByText('The current password is wrong')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByLabelText(/^Your password/).getAttribute('aria-invalid')).toBe('true');
    });

    it('shows the retry time of a 429 above the form', async () => {
      const user = userEvent.setup();
      await openAccount({
        'POST /me/api-keys': problem(429, 'rate-limited', 'Too many requests', {
          retryAfter: 30,
        }),
      });
      await create(user);
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Too many attempts. Try again in 1 minute.',
      );
    });

    it('checks the name and the password in the browser and sends nothing', async () => {
      const user = userEvent.setup();
      const { calls: all } = await openAccount({});
      await user.click(within(keysPanel()).getByRole('button', { name: 'Create key' }));
      expect(await screen.findByText('Enter a name of 1 to 64 characters')).toBeTruthy();
      expect(screen.getAllByText('Enter your password').length).toBeGreaterThan(0);
      expect(calls(all, 'POST', '/me/api-keys')).toHaveLength(0);
    });
  });

  describe('revoking a key', () => {
    it('asks first, then deletes the key and reloads the list', async () => {
      const user = userEvent.setup();
      let revoked = false;
      const { calls: all } = await openAccount({
        'GET /me/api-keys': () =>
          keys(revoked ? { ...keyOne, revokedAt: '2026-12-11T10:00:00.000Z' } : keyOne),
        [`DELETE /me/api-keys/${keyOne.id}`]: () => {
          revoked = true;
          return noContent();
        },
      });
      await user.click(
        await within(keysPanel()).findByRole('button', { name: 'Revoke the key Backup script' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Revoke "Backup script"?' });
      expect(within(dialog).getByText(/stop working at once/)).toBeTruthy();
      expect(calls(all, 'DELETE', `/me/api-keys/${keyOne.id}`)).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
      expect(await screen.findByText('The key Backup script was revoked.')).toBeTruthy();
      expect(await within(keysPanel()).findByText(/^Revoked /)).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('does nothing when cancelled', async () => {
      const user = userEvent.setup();
      const { calls: all } = await openAccount({ 'GET /me/api-keys': keys(keyOne) });
      await user.click(
        await within(keysPanel()).findByRole('button', { name: 'Revoke the key Backup script' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(calls(all, 'DELETE', `/me/api-keys/${keyOne.id}`)).toHaveLength(0);
    });
  });
});
