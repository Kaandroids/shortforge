import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkBody } from '../../shared/links.js';
import { AppRoutes } from '../app/App.js';
import {
  alice,
  json,
  mockApi,
  problem,
  renderWithProviders,
  site,
  type Call,
} from '../test/render.js';

const created: LinkBody = {
  id: 7,
  keyword: 'ship',
  url: 'https://example.com/blog',
  title: 'How we ship',
  shortUrl: 'http://localhost:3000/ship',
  clickCount: 0,
  createdAt: '2026-11-28T10:00:00.000Z',
  updatedAt: '2026-11-28T10:00:00.000Z',
  createdBy: { id: alice.id, username: 'alice' },
};

const base = { 'GET /me': json(200, alice), 'GET /site': json(200, site) };
const posts = (all: Call[]) => all.filter((call) => call.method === 'POST');
const ROUTE =
  '/new?url=https%3A%2F%2Fexample.com%2Fblog&title=How%20we%20ship%20%26%20%23more&keyword=ship';

// Only the clock is faked: the guard reads `Date.now()`, the rest of the test runs in real time.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const field = (name: RegExp) => screen.findByRole('textbox', { name });

describe('quick shorten', () => {
  it('pre-fills the three fields from the query and creates nothing by opening', async () => {
    const calls = mockApi(base);
    renderWithProviders(<AppRoutes />, ROUTE);
    expect(((await field(/Long URL/)) as HTMLInputElement).value).toBe('https://example.com/blog');
    expect(((await field(/^Title/)) as HTMLInputElement).value).toBe('How we ship & #more');
    expect(((await field(/Custom keyword/)) as HTMLInputElement).value).toBe('ship');
    expect(screen.getByRole('heading', { level: 1, name: 'Quick shorten' })).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('never focuses Shorten', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });
    expect(document.activeElement).not.toBe(shorten);
  });

  it('ignores a click within 500 ms of a pre-filled form and then works', async () => {
    const calls = mockApi({ ...base, 'POST /links': json(201, created) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });

    vi.advanceTimersByTime(499);
    await user.click(shorten);
    expect(posts(calls)).toHaveLength(0);

    vi.advanceTimersByTime(1);
    await user.click(shorten);
    expect(await screen.findByText('Link created')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]?.body).toEqual({
      url: 'https://example.com/blog',
      keyword: 'ship',
      title: 'How we ship & #more',
    });
  });

  it('ignores Enter in a field within the guard time as well', async () => {
    const calls = mockApi({ ...base, 'POST /links': json(201, created) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const input = await field(/Long URL/);
    await user.click(input);
    await user.keyboard('{Enter}');
    expect(posts(calls)).toHaveLength(0);
  });

  it('shows the result with a link to the details and one to the list', async () => {
    mockApi({ ...base, 'POST /links': json(201, created) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });
    vi.advanceTimersByTime(500);
    await user.click(shorten);
    const status = await screen.findByRole('status');
    expect(within(status).getByText('localhost:3000/ship')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open details' }).getAttribute('href')).toBe(
      '/links/7',
    );
    expect(screen.getByRole('link', { name: 'Go to links' }).getAttribute('href')).toBe('/');
  });

  it('shows the existing link of a URL that already has one', async () => {
    mockApi({ ...base, 'POST /links': json(200, created) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });
    vi.advanceTimersByTime(500);
    await user.click(shorten);
    expect(await screen.findByText('This URL already has a short link')).toBeTruthy();
  });

  it('shows a taken keyword under the field and keeps the title and URL', async () => {
    mockApi({
      ...base,
      'POST /links': json(
        409,
        {
          type: 'urn:shortforge:problem:conflict',
          title: 'Conflict',
          status: 409,
          detail: 'Conflict.',
          requestId: 'req-1',
          errors: [{ field: 'body.keyword', message: 'This keyword is already taken' }],
        },
        { 'Content-Type': 'application/problem+json' },
      ),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });
    vi.advanceTimersByTime(500);
    await user.click(shorten);
    expect(await screen.findByText('This keyword is already taken')).toBeTruthy();
    expect(((await field(/Custom keyword/)) as HTMLInputElement).getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(((await field(/Long URL/)) as HTMLInputElement).value).toBe('https://example.com/blog');
    expect(((await field(/^Title/)) as HTMLInputElement).value).toBe('How we ship & #more');
  });

  it('keeps the page usable after another error', async () => {
    mockApi({ ...base, 'POST /links': problem(500, 'internal', 'Something went wrong') });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, ROUTE);
    const shorten = await screen.findByRole('button', { name: 'Shorten' });
    vi.advanceTimersByTime(500);
    await user.click(shorten);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Shorten' })).toBeTruthy();
  });

  it('needs no guard for an empty form, and an empty URL sends nothing', async () => {
    const calls = mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/new');
    await user.click(await screen.findByRole('button', { name: 'Shorten' }));
    expect(await screen.findByText('Enter the long URL')).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('highlights Links in the navigation', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, ROUTE);
    await field(/Long URL/);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Links' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });
});
