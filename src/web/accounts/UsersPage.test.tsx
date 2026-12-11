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

const bob = {
  id: '5b1d7a62-0c3e-4d11-8f0a-6d2c1e9a7b01',
  username: 'bob',
  createdAt: '2026-11-20T14:41:00.000Z',
  lastLoginAt: '2026-11-28T16:40:00.000Z',
};
const carol = {
  id: '7c2e8b73-1d4f-4e22-9a1b-7e3d2f0b8c02',
  username: 'carol',
  createdAt: '2026-11-25T07:15:00.000Z',
  lastLoginAt: null,
};
const me = { ...alice, id: alice.id };
const listed = (items: unknown[], extra: Record<string, unknown> = {}) =>
  json(200, {
    items,
    page: 1,
    pageSize: 25,
    totalItems: items.length,
    totalPages: items.length === 0 ? 0 : 1,
    ...extra,
  });

const base = {
  'GET /site': json(200, site),
  'GET /me': json(200, alice),
};
const three = { ...base, 'GET /users?page=1': listed([me, bob, carol]) };

type User = ReturnType<typeof userEvent.setup>;

const wrongOwn = () =>
  problem(400, 'validation', 'Validation failed', {
    errors: [{ field: 'body.currentPassword', message: 'The current password is wrong' }],
  });

async function openDialog(user: User, button: string) {
  await user.click(await screen.findByRole('button', { name: button }));
  return screen.findByRole(button.startsWith('Delete') ? 'alertdialog' : 'dialog');
}

const writes = (calls: Call[]) => calls.filter((call) => call.method !== 'GET');

describe('the users screen', () => {
  it('lists the users with dates, "Never", the badge and no actions for your own row', async () => {
    mockApi(three);
    renderWithProviders(<AppRoutes />, '/users');
    expect(await screen.findByRole('heading', { level: 1, name: 'Users' })).toBeTruthy();
    await screen.findByText('carol');
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    const own = rows[1] as HTMLElement;
    expect(within(own).getByText('You')).toBeTruthy();
    expect(within(own).queryByRole('button')).toBeNull();
    const link = within(own).getByRole('link', {
      name: 'Change your password on the Account screen',
    });
    expect(link.getAttribute('href')).toBe('/account');
    expect(within(rows[3] as HTMLElement).getByText('Never')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset password for bob' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete carol' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /for alice|Delete alice/ })).toBeNull();
    expect(screen.getByText('3 users')).toBeTruthy();
    expect(document.title).toBe('Users · My links');
  });

  it('offers a hint when you are the only user', async () => {
    mockApi({ ...base, 'GET /users?page=1': listed([me]) });
    renderWithProviders(<AppRoutes />, '/users');
    expect(
      await screen.findByText('You are the only user. Add a user to share the work.'),
    ).toBeTruthy();
    expect(screen.getByText('1 user')).toBeTruthy();
  });

  it('shows rows of placeholders while loading', async () => {
    mockApi({ ...base, 'GET /users?page=1': new Promise<Response>(() => undefined) as never });
    renderWithProviders(<AppRoutes />, '/users');
    expect(await screen.findByRole('heading', { level: 1, name: 'Users' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Loading' }).getAttribute('aria-busy')).toBe('true');
  });

  it('shows an alert with the request id and tries again', async () => {
    let attempt = 0;
    mockApi({
      ...base,
      'GET /users?page=1': () =>
        ++attempt === 1 ? problem(500, 'server-error', 'Something went wrong') : listed([me]),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/users');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The users could not be loaded');
    expect(alert.textContent).toContain('req-1');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('cell', { name: /alice/ })).toBeTruthy();
  });

  describe('add user', () => {
    it('asks for the username, the password and your own password, and sends them', async () => {
      const calls = mockApi({
        ...three,
        'POST /users': json(201, {
          id: '9d3f9c84-2e50-4f33-8b2c-8f4e3a1c9d03',
          username: 'dave',
          createdAt: '2026-12-11T09:00:00.000Z',
          lastLoginAt: null,
        }),
      });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Add user');
      expect(dialog.getAttribute('aria-labelledby')).not.toBeNull();
      await user.type(within(dialog).getByLabelText('Username'), ' dave ');
      await user.type(within(dialog).getByLabelText('Password'), 'a-long-enough-pw');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Add user' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('The user dave was added.');
      });
      expect(writes(calls)).toEqual([
        {
          method: 'POST',
          path: '/users',
          body: {
            username: 'dave',
            password: 'a-long-enough-pw',
            currentPassword: 'my-own-password',
          },
        },
      ]);
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    });

    it('checks the fields in the browser before sending anything', async () => {
      const calls = mockApi(three);
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Add user');
      await user.click(within(dialog).getByRole('button', { name: 'Add user' }));
      expect(
        within(dialog).getByText(
          'Use 3 to 64 characters: letters, digits, dot, underscore or hyphen',
        ),
      ).toBeTruthy();
      expect(within(dialog).getByText('Use 12 to 128 characters')).toBeTruthy();
      expect(within(dialog).getByText('Enter your password')).toBeTruthy();
      expect(within(dialog).getByLabelText('Username').getAttribute('aria-invalid')).toBe('true');
      await waitFor(() => {
        expect(document.activeElement).toBe(within(dialog).getByLabelText('Username'));
      });
      expect(writes(calls)).toEqual([]);
    });

    it('shows a taken username under Username and keeps the dialog and the fields', async () => {
      mockApi({
        ...three,
        'POST /users': problem(409, 'conflict', 'Conflict', {
          errors: [{ field: 'body.username', message: 'This username is already taken' }],
        }),
      });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Add user');
      await user.type(within(dialog).getByLabelText('Username'), 'Bob');
      await user.type(within(dialog).getByLabelText('Password'), 'a-long-enough-pw');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Add user' }));
      expect(await within(dialog).findByText('This username is already taken')).toBeTruthy();
      expect(within(dialog).getByLabelText<HTMLInputElement>('Username').value).toBe('Bob');
      expect(within(dialog).queryByRole('alert')).toBeNull();
    });

    it('shows a wrong own password under "Your password"', async () => {
      mockApi({ ...three, 'POST /users': wrongOwn() });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Add user');
      await user.type(within(dialog).getByLabelText('Username'), 'dave');
      await user.type(within(dialog).getByLabelText('Password'), 'a-long-enough-pw');
      await user.type(within(dialog).getByLabelText('Your password'), 'wrong');
      await user.click(within(dialog).getByRole('button', { name: 'Add user' }));
      expect(await within(dialog).findByText('The current password is wrong')).toBeTruthy();
      await waitFor(() => {
        expect(document.activeElement).toBe(within(dialog).getByLabelText('Your password'));
      });
    });

    it('closes with Cancel and starts empty the next time', async () => {
      mockApi(three);
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Add user');
      await user.type(within(dialog).getByLabelText('Username'), 'dave');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      const again = await openDialog(user, 'Add user');
      expect(within(again).getByLabelText<HTMLInputElement>('Username').value).toBe('');
    });
  });

  describe('reset password', () => {
    it('has the box to revoke their keys checked and sends it with the passwords', async () => {
      const calls = mockApi({ ...three, [`POST /users/${bob.id}/password`]: noContent() });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Reset password for bob');
      expect(within(dialog).getByText('Reset password for bob')).toBeTruthy();
      const box = within(dialog).getByRole('checkbox', { name: 'Also revoke their API keys' });
      expect((box as HTMLInputElement).checked).toBe(true);
      await user.type(within(dialog).getByLabelText('New password for bob'), 'brand-new-password');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe(
          'The password of bob was reset. Their sessions were signed out and their API keys revoked.',
        );
      });
      expect(writes(calls)[0]?.body).toEqual({
        password: 'brand-new-password',
        currentPassword: 'my-own-password',
        revokeApiKeys: true,
      });
    });

    it('keeps the keys when the box is unticked and says so', async () => {
      const calls = mockApi({ ...three, [`POST /users/${bob.id}/password`]: noContent() });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Reset password for bob');
      await user.click(
        within(dialog).getByRole('checkbox', { name: 'Also revoke their API keys' }),
      );
      await user.type(within(dialog).getByLabelText('New password for bob'), 'brand-new-password');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toContain('their API keys kept');
      });
      expect((writes(calls)[0]?.body as { revokeApiKeys: boolean }).revokeApiKeys).toBe(false);
    });

    it('shows an error of the new password beside it and a 429 as a notice', async () => {
      let attempt = 0;
      mockApi({
        ...three,
        [`POST /users/${bob.id}/password`]: () =>
          ++attempt === 1
            ? problem(400, 'validation', 'Validation failed', {
                errors: [{ field: 'body.password', message: 'Use 12 to 128 characters' }],
              })
            : problem(429, 'rate-limited', 'Too many requests', { retryAfter: 600 }),
      });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Reset password for bob');
      await user.type(within(dialog).getByLabelText('New password for bob'), 'brand-new-password');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      expect(await within(dialog).findByText('Use 12 to 128 characters')).toBeTruthy();
      await user.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      const alert = await within(dialog).findByRole('alert');
      expect(alert.textContent).toBe('Too many attempts. Try again in 10 minutes.');
    });
  });

  describe('delete user', () => {
    it('asks for a confirmation with your password, then deletes and reports it', async () => {
      const calls = mockApi({ ...three, [`DELETE /users/${carol.id}`]: noContent() });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Delete carol');
      expect(within(dialog).getByText('Delete user carol?')).toBeTruthy();
      expect(within(dialog).getByText(/carol's links stay, without a creator/)).toBeTruthy();
      await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));
      expect(within(dialog).getByText('Enter your password')).toBeTruthy();
      expect(writes(calls)).toEqual([]);
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('The user carol was deleted.');
      });
      expect(writes(calls)).toEqual([
        {
          method: 'DELETE',
          path: `/users/${carol.id}`,
          body: { currentPassword: 'my-own-password' },
        },
      ]);
    });

    it('shows a wrong own password under its field and does not close', async () => {
      mockApi({ ...three, [`DELETE /users/${carol.id}`]: wrongOwn() });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Delete carol');
      await user.type(within(dialog).getByLabelText('Your password'), 'wrong');
      await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));
      expect(await within(dialog).findByText('The current password is wrong')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('');
    });

    it('shows an error that is not a field (an unknown user) as a notice in the dialog', async () => {
      mockApi({
        ...three,
        [`DELETE /users/${carol.id}`]: problem(404, 'not-found', 'Not found'),
      });
      const user = userEvent.setup();
      renderWithProviders(<AppRoutes />, '/users');
      const dialog = await openDialog(user, 'Delete carol');
      await user.type(within(dialog).getByLabelText('Your password'), 'my-own-password');
      await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));
      expect((await within(dialog).findByRole('alert')).textContent).toContain('Not found');
    });
  });

  it('is part of the navigation', async () => {
    mockApi(three);
    renderWithProviders(<AppRoutes />, '/users');
    const link = (await screen.findAllByRole('link', { name: 'Users' }))[0];
    expect(link?.getAttribute('href')).toBe('/users');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });
});
