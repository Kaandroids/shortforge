import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/App.js';
import { json, mockApi, problem, renderWithProviders, site, type Call } from '../test/render.js';

const open = { 'GET /site': json(200, site), 'GET /setup': json(200, { required: true }) };
const goodPassword = 'a-long-enough-password';

function location(): { path: string; state: unknown } {
  const probe = screen.getByTestId('location');
  return { path: probe.textContent, state: JSON.parse(probe.dataset['state'] ?? 'null') };
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  values: { token?: string; username?: string; password?: string; repeat?: string },
) {
  const { token = 'tok', username = 'alice', password = goodPassword, repeat = password } = values;
  await user.type(screen.getByLabelText(/Setup token/), token);
  await user.type(screen.getByLabelText(/^Username/), username);
  await user.type(screen.getByLabelText(/^Password/), password);
  await user.type(screen.getByLabelText(/^Repeat password/), repeat);
}

const submit = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Create account and continue' }));

function posts(calls: Call[]): Call[] {
  return calls.filter((call) => call.method === 'POST' && call.path === '/setup');
}

describe('the setup screen', () => {
  it('shows the form with the log instructions, labelled fields and the site name as default', async () => {
    mockApi(open);
    renderWithProviders(<AppRoutes />, '/setup');
    expect(await screen.findByRole('heading', { level: 1, name: 'Set up My links' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('docker compose logs shortforge');
    for (const label of [/Setup token/, /Site name/, /^Username/, /^Password/, /^Repeat/]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByLabelText<HTMLInputElement>(/Site name/).value).toBe('My links');
    expect(document.title).toBe('First-run setup · My links');
  });

  it('goes to the sign-in screen when setup is not required', async () => {
    mockApi({ ...open, 'GET /setup': json(200, { required: false }) });
    renderWithProviders(<AppRoutes />, '/setup');
    await waitFor(() => {
      expect(location().path).toBe('/login');
    });
  });

  it('refuses passwords that differ in the browser, beside the repeat field', async () => {
    const calls = mockApi(open);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, { repeat: `${goodPassword}x` });
    await submit(user);
    expect(await screen.findByText('The passwords do not match')).toBeTruthy();
    const repeat = screen.getByLabelText(/^Repeat password/);
    expect(repeat.getAttribute('aria-invalid')).toBe('true');
    expect(repeat.getAttribute('aria-describedby')).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('refuses a short username and password in the browser with the server messages', async () => {
    const calls = mockApi(open);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, { username: 'al', password: 'short' });
    await submit(user);
    expect(
      await screen.findByText('Use 3 to 64 characters: letters, digits, dot, underscore or hyphen'),
    ).toBeTruthy();
    expect(screen.getByText('Use 12 to 128 characters')).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('sends the form, then shows sign-in with the notice', async () => {
    let done = false;
    const calls = mockApi({
      ...open,
      // Once the first user exists, the sign-in screen finds setup closed.
      'GET /setup': () => json(200, { required: !done }),
      'POST /setup': () => {
        done = true;
        return json(201, { username: 'alice' });
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, { token: 'the-token' });
    await submit(user);
    await waitFor(() => {
      expect(location().path).toBe('/login');
    });
    expect(await screen.findByText('Setup complete. Sign in.')).toBeTruthy();
    expect(posts(calls)[0]?.body).toEqual({
      token: 'the-token',
      siteName: 'My links',
      username: 'alice',
      password: goodPassword,
    });
    expect((await screen.findByRole('status')).textContent).toBe('Setup complete. Sign in.');
  });

  it('shows the 403 message, marks the token and keeps the other fields', async () => {
    mockApi({
      ...open,
      'POST /setup': problem(403, 'forbidden', 'Setup token invalid', {
        detail: 'Use the token from the server log, or restart the container to get a new one.',
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, {});
    await submit(user);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Setup token invalid');
    expect(alert.textContent).toContain('Use the token from the server log');
    expect(screen.getByLabelText(/Setup token/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText<HTMLInputElement>(/^Username/).value).toBe('alice');
    expect(location().path).toBe('/setup');
  });

  it('shows 400 field errors beside their fields', async () => {
    mockApi({
      ...open,
      'POST /setup': problem(400, 'validation', 'Invalid request', {
        errors: [{ field: 'body.username', message: 'Server says no to this name' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, {});
    await submit(user);
    expect(await screen.findByText('Server says no to this name')).toBeTruthy();
    expect(screen.getByLabelText(/^Username/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the wait in minutes on a 429', async () => {
    mockApi({
      ...open,
      'POST /setup': problem(429, 'rate-limited', 'Too many requests', { retryAfter: 840 }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, {});
    await submit(user);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again in 14 minutes.',
    );
  });

  it('shows the network error when the server cannot be reached', async () => {
    mockApi({ ...open, 'POST /setup': () => Promise.reject(new TypeError('failed')) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/setup');
    await screen.findByLabelText(/Setup token/);
    await fill(user, {});
    await submit(user);
    expect((await screen.findByRole('alert')).textContent).toBe('The server cannot be reached');
  });
});
