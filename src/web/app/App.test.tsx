import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { LoginPage } from '../accounts/LoginPage.js';
import { setMediaQueries } from '../test/setup.js';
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
import { AppRoutes } from './App.js';
import type { ScreenDef } from './screens.js';
import { useFormatDateTime } from './dates.js';

const signedIn = {
  'GET /me': json(200, alice),
  'GET /site': json(200, site),
};

function location(): { path: string; state: unknown } {
  const probe = screen.getByTestId('location');
  return { path: probe.textContent, state: JSON.parse(probe.dataset['state'] ?? 'null') };
}

function count(calls: Call[], method: string, path: string): number {
  return calls.filter((call) => call.method === method && call.path === path).length;
}

describe('the layout', () => {
  it('shows the site name, the navigation, the user menu and one h1 in their landmarks', async () => {
    mockApi(signedIn);
    renderWithProviders(<AppRoutes />);

    const banner = await screen.findByRole('banner');
    expect(within(banner).getByRole('link', { name: 'My links' })).toBeTruthy();
    const nav = within(banner).getByRole('navigation', { name: 'Main' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Links', 'Tools']);
    expect(within(nav).getByRole('link', { name: 'Links' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      within(nav).getByRole('link', { name: 'Tools' }).getAttribute('aria-current'),
    ).toBeNull();
    expect(within(banner).getByRole('button', { name: 'alice' })).toBeTruthy();

    const main = screen.getByRole('main');
    expect(main.id).toBe('content');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(main).getByRole('heading', { level: 1 }).textContent).toBe('Links');
    expect(within(main).getByText('Link management is not available yet.')).toBeTruthy();
    expect(document.title).toBe('Links · My links');
  });

  it('shows Shortforge when the site cannot be read', async () => {
    mockApi({
      'GET /me': json(200, alice),
      'GET /site': problem(503, 'unavailable', 'Service unavailable'),
    });
    renderWithProviders(<AppRoutes />);
    const banner = await screen.findByRole('banner');
    expect(within(banner).getByRole('link', { name: 'Shortforge' })).toBeTruthy();
    expect(document.title).toBe('Links · Shortforge');
  });

  it('renders the site name as text, never as markup', async () => {
    mockApi({
      'GET /me': json(200, alice),
      'GET /site': json(200, { ...site, siteName: '<script>alert(1)</script>' }),
    });
    const { container } = renderWithProviders(<AppRoutes />);
    const banner = await screen.findByRole('banner');
    await within(banner).findByRole('link', { name: '<script>alert(1)</script>' });
    expect(container.querySelector('script')).toBeNull();
    expect(document.title).toBe('Links · <script>alert(1)</script>');
  });

  it('renders an username with markup as text too', async () => {
    mockApi({
      'GET /me': json(200, { ...alice, username: '<img src=x onerror=alert(1)>' }),
      'GET /site': json(200, site),
    });
    const { container } = renderWithProviders(<AppRoutes />);
    await screen.findByRole('button', { name: '<img src=x onerror=alert(1)>' });
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows a page of another module added to the registry, without a change of the layout', async () => {
    mockApi(signedIn);
    const extra: ScreenDef = {
      path: '/reports',
      layout: 'shell',
      element: <h1>Reports page</h1>,
      nav: { label: 'web.nav.tools', order: 15 },
    };
    const screens: ScreenDef[] = [
      {
        path: '/',
        layout: 'shell',
        element: <h1>Start</h1>,
        nav: { label: 'web.nav.links', order: 10 },
      },
      extra,
    ];
    renderWithProviders(<AppRoutes screens={screens} />, '/reports');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/', '/reports']);
    expect(screen.getByRole('heading', { level: 1, name: 'Reports page' })).toBeTruthy();
  });

  it('shows "Page not found" inside the shell for an unknown route', async () => {
    mockApi(signedIn);
    renderWithProviders(<AppRoutes />, '/no/such/page');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'alice' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to links' }).getAttribute('href')).toBe('/');
    expect(document.title).toBe('Page not found · My links');
  });

  it('shows the Tools placeholder with its own h1', async () => {
    mockApi(signedIn);
    renderWithProviders(<AppRoutes />, '/tools');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tools' })).toBeTruthy();
    expect(screen.getByText('The bookmarklet is not available yet.')).toBeTruthy();
  });

  it('renders the login and setup routes without the layout', async () => {
    mockApi({ 'GET /site': json(200, site), 'GET /setup': json(200, { required: true }) });
    for (const route of ['/login', '/setup']) {
      const { unmount } = renderWithProviders(<AppRoutes />, route);
      expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
      expect(screen.getByRole('main')).toBeTruthy();
      expect(screen.queryByRole('banner')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      unmount();
    }
  });
});

describe('keyboard use', () => {
  it('opens and closes the user menu with the keyboard', async () => {
    mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const button = await screen.findByRole('button', { name: 'alice' });
    expect(screen.queryByRole('menu')).toBeNull();

    button.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Signed in as alice')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeTruthy();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    // Focus is inside the menu, so that the arrow keys work.
    await waitFor(() => {
      expect(menu.contains(document.activeElement)).toBe(true);
    });

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('has the skip link as the first stop, and it moves focus to the content', async () => {
    mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    await screen.findByRole('banner');
    // The first load does not move focus to the heading, so the skip link is the first Tab stop.
    expect(document.activeElement).toBe(document.body);
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(document.activeElement).toBe(skip);
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('moves focus to the h1 after a navigation', async () => {
    mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    await user.click(await screen.findByRole('link', { name: 'Tools' }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Tools' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('opens the navigation with the burger on a small screen', async () => {
    setMediaQueries(() => false);
    mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const burger = await screen.findByRole('button', { name: 'Open navigation' });
    expect(burger.getAttribute('aria-expanded')).toBe('false');
    const controlled = burger.getAttribute('aria-controls') ?? '';
    expect(document.getElementById(controlled)).not.toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    await user.click(burger);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link')).toHaveLength(2);
    const close = screen.getByRole('button', { name: 'Close navigation' });
    expect(close.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(controlled)?.contains(nav)).toBe(true);
    await user.click(within(nav).getByRole('link', { name: 'Tools' }));
    await screen.findByRole('heading', { level: 1, name: 'Tools' });
    await waitFor(() => {
      expect(screen.queryByRole('navigation')).toBeNull();
    });
  });
});

describe('loading and failure', () => {
  it('shows a labelled loader while the user loads', async () => {
    let release: () => void = () => undefined;
    mockApi({
      'GET /me': () =>
        new Promise((resolve) => {
          release = () => {
            resolve(json(200, alice));
          };
        }),
      'GET /site': json(200, site),
    });
    renderWithProviders(<AppRoutes />);
    expect(await screen.findByRole('status', { name: 'Loading' })).toBeTruthy();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();
    act(() => {
      release();
    });
    expect(await screen.findByRole('banner')).toBeTruthy();
  });

  it('shows an error other than 401 with its request id and a way to try again', async () => {
    let attempts = 0;
    mockApi({
      'GET /me': () => {
        attempts += 1;
        return attempts === 1
          ? problem(500, 'server-error', 'Something went wrong')
          : json(200, alice);
      },
      'GET /site': json(200, site),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Something went wrong.');
    expect(alert.textContent).toContain('req-1');
    expect(location().path).toBe('/');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('banner')).toBeTruthy();
  });
});

describe('a 401', () => {
  it('sends a signed-out visitor to the login route with the requested route, without a notice', async () => {
    mockApi({
      'GET /me': problem(401, 'unauthenticated', 'Authentication required'),
      'GET /site': json(200, site),
    });
    renderWithProviders(<AppRoutes />, '/tools?x=1');
    await screen.findByRole('heading', { level: 1, name: 'My links' });
    expect(location().path).toBe('/login?next=%2Ftools%3Fx%3D1');
    expect(location().state).toEqual({});
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('goes to plain /login when the requested route is the start page', async () => {
    mockApi({
      'GET /me': problem(401, 'unauthenticated', 'Authentication required'),
      'GET /site': json(200, site),
    });
    renderWithProviders(<AppRoutes />, '/');
    await screen.findByRole('button', { name: 'Sign in' });
    expect(location().path).toBe('/login');
  });

  it('keeps nothing of a route that is not safe to return to', async () => {
    mockApi({
      'GET /me': problem(401, 'unauthenticated', 'Authentication required'),
      'GET /site': json(200, site),
    });
    renderWithProviders(<AppRoutes />, '/a//b');
    await screen.findByRole('button', { name: 'Sign in' });
    expect(location().path).toBe('/login');
  });

  it('tells a user whose session ended while they worked, and clears what was cached', async () => {
    let meCalls = 0;
    mockApi({
      'GET /me': () => {
        meCalls += 1;
        return meCalls === 1
          ? json(200, alice)
          : problem(401, 'unauthenticated', 'Authentication required');
      },
      'GET /site': json(200, site),
    });
    const { queryClient } = renderWithProviders(<AppRoutes />, '/tools');
    await screen.findByRole('banner');
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    });
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toBe('Your session has ended. Sign in again.');
    expect(location().path).toBe('/login?next=%2Ftools');
    expect(queryClient.getQueryData(['me'])).toBeUndefined();
  });
});

describe('sign out', () => {
  it('sends DELETE /session and shows the login route with the notice', async () => {
    const calls = mockApi({ ...signedIn, 'DELETE /session': noContent() });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/tools');
    await user.click(await screen.findByRole('button', { name: 'alice' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toBe('Logged out successfully');
    expect(location().path).toBe('/login');
    expect(count(calls, 'DELETE', '/session')).toBe(1);
    // Signing out must not look like a lost session: no second /me call and no next parameter.
    expect(count(calls, 'GET', '/me')).toBe(1);
  });

  it('shows the same result when the session had already ended (401)', async () => {
    const calls = mockApi({
      ...signedIn,
      'DELETE /session': problem(401, 'unauthenticated', 'Authentication required'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    await user.click(await screen.findByRole('button', { name: 'alice' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect((await screen.findByRole('status')).textContent).toBe('Logged out successfully');
    expect(location().path).toBe('/login');
    expect(count(calls, 'GET', '/me')).toBe(1);
  });

  it('stays and shows an alert for any other error', async () => {
    mockApi({
      ...signedIn,
      'DELETE /session': problem(500, 'server-error', 'Something went wrong'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    await user.click(await screen.findByRole('button', { name: 'alice' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Signing out failed. Try again.');
    expect(location().path).toBe('/');
    expect(screen.getByRole('banner')).toBeTruthy();
  });
});

describe('the login placeholder', () => {
  it('shows the heading with the site name, the notices and a plain form', async () => {
    mockApi({ 'GET /site': json(200, site) });
    renderWithProviders(<AppRoutes />, '/login');
    expect(await screen.findByRole('heading', { level: 1, name: 'My links' })).toBeTruthy();
    expect(screen.getByText('Sign in to the admin area')).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.title).toBe('Sign in · My links');
  });

  it('signs in and returns to the requested route', async () => {
    const calls = mockApi({
      ...signedIn,
      'POST /session': json(201, { id: alice.id, username: 'alice' }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login?next=%2Ftools');
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tools' })).toBeTruthy();
    expect(location().path).toBe('/tools');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      username: 'alice',
      password: 'correct horse battery',
    });
  });

  it.each([
    ['an address on another site', '//evil.example/x'],
    ['an address with a scheme', 'https://evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a control character', '/a%0Ab'],
    ['the login route', '/login'],
  ])('returns to the start page for %s', async (_name, next) => {
    mockApi({
      ...signedIn,
      'POST /session': json(201, { id: alice.id, username: 'alice' }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, `/login?next=${encodeURIComponent(next)}`);
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Links' })).toBeTruthy();
    expect(location().path).toBe('/');
  });

  it('shows one error for a wrong password, keeps the username and does not redirect', async () => {
    mockApi({
      'GET /site': json(200, site),
      'POST /session': problem(401, 'unauthenticated', 'Invalid username or password'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/login?next=%2Ftools');
    await user.type(await screen.findByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid username or password');
    expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('alice');
    expect(location().path).toBe('/login?next=%2Ftools');
  });

  it.each([
    ['loggedOut', 'Logged out successfully'],
    ['setupDone', 'Setup complete. Sign in.'],
    ['sessionEnded', 'Your session has ended. Sign in again.'],
  ])('shows the notice %s', async (notice, text) => {
    mockApi({ 'GET /site': json(200, site) });
    render(
      <MantineProvider env="test">
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={[{ pathname: '/login', state: { notice } }]}>
            <LoginPage />
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    );
    expect((await screen.findByRole('status')).textContent).toBe(text);
  });
});

describe('dates', () => {
  function Date1() {
    const format = useFormatDateTime();
    return <p data-testid="date">{format('2026-06-01T23:30:00.000Z')}</p>;
  }

  it('writes dates in the time zone of the site', async () => {
    mockApi({ 'GET /site': json(200, site) });
    renderWithProviders(<Date1 />);
    // Europe/Berlin is two hours ahead of UTC in June.
    await waitFor(() => {
      expect(screen.getByTestId('date').textContent).toBe('Jun 2, 2026, 1:30 AM');
    });
  });

  it('writes them in UTC when the site cannot be read', () => {
    mockApi({ 'GET /site': problem(503, 'unavailable', 'Service unavailable') });
    renderWithProviders(<Date1 />);
    expect(screen.getByTestId('date').textContent).toBe('Jun 1, 2026, 11:30 PM');
  });
});
