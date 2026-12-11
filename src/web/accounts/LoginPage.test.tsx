import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/App.js';
import type { LoginState } from '../app/next.js';
import {
  alice,
  json,
  mockApi,
  problem,
  renderWithProviders,
  site,
  type Call,
} from '../test/render.js';

const open = { 'GET /site': json(200, site), 'GET /setup': json(200, { required: false }) };
const signedIn = { ...open, 'GET /me': json(200, alice) };
const good = json(201, { id: alice.id, username: 'alice' });

function location(): string {
  return screen.getByTestId('location').textContent;
}

type User = ReturnType<typeof userEvent.setup>;

async function fill(user: User, username: string, password: string) {
  if (username !== '') await user.type(await screen.findByLabelText('Username'), username);
  if (password !== '') await user.type(screen.getByLabelText('Password'), password);
}

const submit = (user: User) => user.click(screen.getByRole('button', { name: 'Sign in' }));

const posts = (calls: Call[]) => calls.filter((call) => call.path === '/session');

describe('the sign-in screen', () => {
  it('shows the heading with the site name, labelled fields and no notice', async () => {
    mockApi(open);
    renderWithProviders(<AppRoutes />, '/login');
    expect(await screen.findByRole('heading', { level: 1, name: 'My links' })).toBeTruthy();
    expect(screen.getByText('Sign in to the admin area')).toBeTruthy();
    expect(screen.getByLabelText('Username').getAttribute('autocomplete')).toBe('username');
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('current-password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.title).toBe('Sign in · My links');
  });

  it('sends JSON to POST /session and returns to the requested route', async () => {
    const calls = mockApi({ ...signedIn, 'POST /session': good });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login?next=%2Ftools');
    await fill(user, 'alice', 'correct horse battery');
    await submit(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'Tools' })).toBeTruthy();
    expect(location()).toBe('/tools');
    expect(posts(calls)[0]?.body).toEqual({ username: 'alice', password: 'correct horse battery' });
  });

  it('sends the username without surrounding blanks', async () => {
    const calls = mockApi({ ...signedIn, 'POST /session': good });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, '  alice ', 'correct horse battery');
    await submit(user);
    await screen.findByRole('heading', { level: 1, name: 'Links' });
    expect(posts(calls)[0]?.body).toEqual({ username: 'alice', password: 'correct horse battery' });
  });

  it('lands on the start page without a requested route', async () => {
    mockApi({ ...signedIn, 'POST /session': good });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'correct horse battery');
    await submit(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'Links' })).toBeTruthy();
    expect(location()).toBe('/');
  });

  it('submits with the Enter key', async () => {
    const calls = mockApi({ ...signedIn, 'POST /session': good });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'correct horse battery{Enter}');
    await screen.findByRole('heading', { level: 1, name: 'Links' });
    expect(posts(calls)).toHaveLength(1);
  });

  it.each([
    ['an address on another site', '//evil.example/x'],
    ['an address with a scheme', 'https://evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a control character', '/a%0Ab'],
    ['the login route', '/login'],
    ['the setup route', '/setup'],
  ])('returns to the start page for %s', async (_name, next) => {
    mockApi({ ...signedIn, 'POST /session': good });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, `/login?next=${encodeURIComponent(next)}`);
    await fill(user, 'alice', 'correct horse battery');
    await submit(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'Links' })).toBeTruthy();
    expect(location()).toBe('/');
  });

  it('shows one error for wrong credentials, keeps the username, clears the password and focuses it', async () => {
    mockApi({
      ...open,
      'POST /session': problem(401, 'unauthenticated', 'Invalid username or password'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login?next=%2Ftools');
    await fill(user, 'alice', 'wrong');
    await submit(user);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Invalid username or password');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('alice');
    expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Password'));
    });
    expect(location()).toBe('/login?next=%2Ftools');
  });

  it('removes the error when the next attempt starts', async () => {
    let attempt = 0;
    mockApi({
      ...signedIn,
      'POST /session': () =>
        ++attempt === 1 ? problem(401, 'unauthenticated', 'Invalid username or password') : good,
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'wrong');
    await submit(user);
    await screen.findByRole('alert');
    await user.type(screen.getByLabelText('Password'), 'right');
    await submit(user);
    await screen.findByRole('heading', { level: 1, name: 'Links' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('checks empty fields before sending, with errors beside the fields', async () => {
    const calls = mockApi(open);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await screen.findByLabelText('Username');
    await submit(user);
    expect(await screen.findByText('Enter your username')).toBeTruthy();
    expect(screen.getByText('Enter your password')).toBeTruthy();
    for (const label of ['Username', 'Password']) {
      const field = screen.getByLabelText(label);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBeTruthy();
    }
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Username'));
    });
    expect(posts(calls)).toHaveLength(0);
  });

  it('names only the empty field', async () => {
    const calls = mockApi(open);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', '');
    await submit(user);
    expect(await screen.findByText('Enter your password')).toBeTruthy();
    expect(screen.queryByText('Enter your username')).toBeNull();
    expect(screen.getByLabelText('Username').getAttribute('aria-invalid')).toBeNull();
    expect(posts(calls)).toHaveLength(0);
  });

  it('shows the field errors of a 400 beside their fields', async () => {
    mockApi({
      ...open,
      'POST /session': problem(400, 'validation', 'Invalid request', {
        errors: [{ field: 'body.username', message: 'Not a valid username' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'x');
    await submit(user);
    expect(await screen.findByText('Not a valid username')).toBeTruthy();
    expect(screen.getByLabelText('Username').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the wait in minutes on a 429', async () => {
    mockApi({
      ...open,
      'POST /session': problem(429, 'rate-limited', 'Too many requests', { retryAfter: 840 }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'wrong');
    await submit(user);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again in 14 minutes.',
    );
    expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('alice');
    expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('');
    expect(document.activeElement).not.toBe(screen.getByLabelText('Password'));
  });

  it.each([
    [1, 'Too many attempts. Try again in 1 minute.'],
    [61, 'Too many attempts. Try again in 2 minutes.'],
    [undefined, 'Too many attempts. Try again in 1 minute.'],
  ])('rounds a wait of %s seconds up to whole minutes', async (retryAfter, text) => {
    mockApi({
      ...open,
      'POST /session': problem(
        429,
        'rate-limited',
        'Too many requests',
        retryAfter === undefined ? {} : { retryAfter },
      ),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'wrong');
    await submit(user);
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('shows the service-unavailable answer with its detail and keeps both fields', async () => {
    mockApi({
      ...open,
      'POST /session': problem(503, 'unavailable', 'Service unavailable', {
        detail: 'Too many sign-ins are being checked; try again in a moment.',
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'secret-value');
    await submit(user);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Service unavailable');
    expect(alert.textContent).toContain('Too many sign-ins are being checked');
    expect(screen.getByLabelText<HTMLInputElement>('Password').value).toBe('secret-value');
  });

  it('shows the network error when the server cannot be reached', async () => {
    mockApi({ ...open, 'POST /session': () => Promise.reject(new TypeError('failed')) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'secret-value');
    await submit(user);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The server cannot be reached');
    expect(alert.textContent).toContain('Check your connection and try again.');
    expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('alice');
  });

  it('marks the button busy while the request is pending and sends once', async () => {
    let release: (response: Response) => void = () => undefined;
    const calls = mockApi({
      ...signedIn,
      'POST /session': () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login');
    await fill(user, 'alice', 'correct horse battery');
    await submit(user);
    const button = await screen.findByRole('button', { name: 'Sign in' });
    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('true');
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('alice');
    await user.keyboard('{Enter}');
    release(good);
    await screen.findByRole('heading', { level: 1, name: 'Links' });
    expect(posts(calls)).toHaveLength(1);
  });

  it.each([
    ['loggedOut', 'Logged out successfully'],
    ['setupDone', 'Setup complete. Sign in.'],
    ['sessionEnded', 'Your session has ended. Sign in again.'],
  ] as const)('shows the notice %s as a status', async (notice, text) => {
    mockApi(open);
    const state: LoginState = { notice };
    renderWithProviders(<AppRoutes />, { pathname: '/login', state });
    const shown = await screen.findByText(text);
    expect(shown.closest('[role="status"]')).toBeTruthy();
  });

  it('takes the notice out of the history entry, so that a reload does not repeat it', async () => {
    mockApi(open);
    renderWithProviders(<AppRoutes />, { pathname: '/login', state: { notice: 'loggedOut' } });
    expect(await screen.findByText('Logged out successfully')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('location').dataset['state']).toBe('null');
    });
    expect(screen.getByText('Logged out successfully')).toBeTruthy();
  });

  it('replaces the notice with the error of a failed attempt', async () => {
    mockApi({
      ...open,
      'POST /session': problem(401, 'unauthenticated', 'Invalid username or password'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { pathname: '/login', state: { notice: 'loggedOut' } });
    expect(
      (await screen.findByText('Logged out successfully')).closest('[role="status"]'),
    ).toBeTruthy();
    await fill(user, 'alice', 'wrong');
    await submit(user);
    await screen.findByRole('alert');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('goes to the setup screen while no user exists', async () => {
    mockApi({ ...open, 'GET /setup': json(200, { required: true }) });
    renderWithProviders(<AppRoutes />, '/login');
    await waitFor(() => {
      expect(location()).toBe('/setup');
    });
  });

  it('stays when the setup status cannot be read', async () => {
    mockApi({ ...open, 'GET /setup': problem(503, 'unavailable', 'Service unavailable') });
    renderWithProviders(<AppRoutes />, '/login');
    expect(await screen.findByLabelText('Username')).toBeTruthy();
    expect(location()).toBe('/login');
  });
});
