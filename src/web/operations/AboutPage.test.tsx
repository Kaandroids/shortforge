import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/App.js';
import { alice, json, mockApi, problem, renderWithProviders, site } from '../test/render.js';

const about = {
  version: '0.2.0',
  yourls: { name: 'YOURLS', url: 'https://yourls.org', licence: 'MIT' },
  components: [
    { name: 'fastify', version: '5.12.8', licence: 'MIT', url: 'https://fastify.dev' },
    { name: 'zod', version: '4.6.7', licence: 'MIT', url: 'https://zod.dev' },
  ],
};
const signedIn = {
  'GET /me': json(200, alice),
  'GET /site': json(200, site),
  'GET /about': json(200, about),
};

describe('the About screen', () => {
  it('is reached from the navigation and shows the version, the credit and the list', async () => {
    mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('link', { name: 'About' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'About' })).toBeTruthy();
    expect(document.title).toBe('About · My links');
    expect(screen.getByText('0.2.0')).toBeTruthy();
    const credit = screen.getByRole('link', { name: 'YOURLS' });
    expect(credit.getAttribute('href')).toBe('https://yourls.org');
    expect(credit.parentElement?.textContent).toContain('independent rewrite of YOURLS');
    expect(credit.parentElement?.textContent).toContain(
      'YOURLS is published under the MIT licence',
    );
    expect(screen.getByText(/never checks for updates/)).toBeTruthy();
    const list = screen.getByRole('region', { name: 'Third-party packages' });
    expect(within(list).getByRole('link', { name: 'zod' }).getAttribute('href')).toBe(
      'https://zod.dev',
    );
    expect(within(list).getAllByRole('row')).toHaveLength(3);
  });

  it('shows the geolocation database with its release month and the CC BY 4.0 attribution', async () => {
    const dbip = {
      name: 'DB-IP IP to Country Lite',
      version: '2026-12',
      licence: 'CC BY 4.0',
      url: 'https://db-ip.com',
      date: '2026-12',
    };
    mockApi({
      ...signedIn,
      'GET /about': json(200, { ...about, components: [dbip, ...about.components] }),
    });
    renderWithProviders(<AppRoutes />, '/about');
    const section = await screen.findByRole('region', { name: 'Geolocation database' });
    expect(
      within(section).getByRole('link', { name: 'IP to Country Lite' }).getAttribute('href'),
    ).toBe('https://db-ip.com');
    expect(within(section).getByRole('link', { name: 'CC BY 4.0' }).getAttribute('href')).toBe(
      'https://creativecommons.org/licenses/by/4.0/',
    );
    expect(within(section).getByText('December 2026')).toBeTruthy();
    expect(
      within(section).getByText(
        'IP geolocation by DB-IP, licensed CC BY 4.0, release December 2026. Countries come from this file and are never looked up online.',
      ),
    ).toBeTruthy();
    // Between the site name and the third-party list.
    const order = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(order).toEqual([
      'Shortforge',
      'Site name',
      'Geolocation database',
      'Third-party software',
    ]);
  });

  it('says so when this build has no geolocation database', async () => {
    mockApi(signedIn);
    renderWithProviders(<AppRoutes />, '/about');
    const section = await screen.findByRole('region', { name: 'Geolocation database' });
    expect(section.textContent).toContain(
      'This build has no geolocation database. Clicks are recorded without a country.',
    );
    expect(within(section).queryByRole('link')).toBeNull();
  });

  it('says so when the list is empty', async () => {
    mockApi({ ...signedIn, 'GET /about': json(200, { ...about, components: [] }) });
    renderWithProviders(<AppRoutes />, '/about');
    expect(await screen.findByText('No third-party list in this build.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows an error when the information cannot be loaded', async () => {
    mockApi({ ...signedIn, 'GET /about': problem(500, 'server-error', 'Server error') });
    renderWithProviders(<AppRoutes />, '/about');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The About information could not be loaded. Try again later.',
    );
  });

  it('saves the site name, shows the notice and updates the title', async () => {
    const calls = mockApi({
      ...signedIn,
      'PATCH /site': (call) =>
        json(200, { ...site, siteName: (call.body as { siteName: string }).siteName.trim() }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/about');
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: /^Site name/ });
    expect(field.value).toBe('My links');
    await user.clear(field);
    await user.type(field, 'Our links ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('status')).textContent).toBe('The site name was saved.');
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      siteName: 'Our links ',
    });
    await waitFor(() => {
      expect(document.title).toBe('About · Our links');
    });
  });

  it('refuses an empty name in the browser, without a request', async () => {
    const calls = mockApi(signedIn);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/about');
    await user.clear(await screen.findByRole('textbox', { name: /^Site name/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Use 1 to 64 characters')).toBeTruthy();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('shows the message of a 400 under the field', async () => {
    mockApi({
      ...signedIn,
      'PATCH /site': problem(400, 'validation', 'Validation failed', {
        errors: [{ field: 'body.siteName', message: 'Use 1 to 64 characters' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/about');
    const field = await screen.findByRole('textbox', { name: /^Site name/ });
    await user.type(field, 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(field.getAttribute('aria-invalid')).toBe('true');
    });
    expect(screen.getByText('Use 1 to 64 characters')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
