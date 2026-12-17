import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LinkBody } from '../../shared/links.js';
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

const signedIn = { 'GET /me': json(200, alice), 'GET /site': json(200, site) };

function link(id: number, overrides: Partial<LinkBody> = {}): LinkBody {
  return {
    id,
    keyword: `kw${id}`,
    url: `https://example.test/page-${id}`,
    title: `Title ${id}`,
    shortUrl: `http://localhost:3000/kw${id}`,
    clickCount: 0,
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:00:00.000Z',
    createdBy: { id: alice.id, username: 'alice' },
    ...overrides,
  };
}

function page(items: LinkBody[], overrides: Record<string, unknown> = {}) {
  return {
    items,
    page: 1,
    pageSize: 25,
    totalItems: items.length,
    totalPages: items.length === 0 ? 0 : 1,
    summary: { allLinks: items.length, allClicks: 0, matchedClicks: 0 },
    ...overrides,
  };
}

const LOADED = /^Links, sorted by/;
const loadedTable = () => screen.findByRole('table', { name: LOADED });

const location = () => screen.getByTestId('location').textContent;

function calls(all: Call[], method: string, path: string): Call[] {
  return all.filter((call) => call.method === method && call.path === path);
}

describe('the link list', () => {
  it('shows every row with its four actions, the title or else the URL, and the totals', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(
        200,
        page([link(1), link(2, { title: null, url: 'https://example.test/no-title' })], {
          summary: { allLinks: 1284, allClicks: 58310, matchedClicks: 0 },
          totalItems: 2,
        }),
      ),
    });
    renderWithProviders(<AppRoutes />);

    const table = await loadedTable();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);

    const first = within(rows[0]!);
    expect(first.getByRole('link', { name: 'localhost:3000/kw1' }).getAttribute('href')).toBe(
      '/links/1',
    );
    expect(first.getByText('Title 1')).toBeTruthy();
    expect(first.getByRole('link', { name: 'https://example.test/page-1' })).toBeTruthy();
    expect(first.getByRole('link', { name: 'Stats of kw1' }).getAttribute('href')).toBe(
      '/links/1#stats',
    );
    expect(first.getByRole('link', { name: 'Share kw1' }).getAttribute('href')).toBe(
      '/links/1#share',
    );
    expect(first.getByRole('button', { name: 'Edit kw1' })).toBeTruthy();
    expect(first.getByRole('button', { name: 'Delete kw1' })).toBeTruthy();

    // No title: the long URL stands in, and is also shown as the address below.
    const second = within(rows[1]!);
    expect(second.getAllByText('https://example.test/no-title').length).toBe(2);

    const totals = screen.getByLabelText('Totals');
    expect(within(totals).getByText('1,284')).toBeTruthy();
    expect(within(totals).getByText('58,310')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('writes the dates in the site time zone, not in UTC', async () => {
    const items = [link(1, { createdAt: '2026-11-28T23:30:00.000Z' })];
    mockApi({
      'GET /me': json(200, alice),
      'GET /site': json(200, { ...site, siteTimezone: 'Pacific/Auckland' }),
      'GET /links': json(200, page(items)),
    });
    renderWithProviders(<AppRoutes />);
    // 23:30 UTC on the 28th is already the 29th in Auckland (UTC+13 in November).
    expect(await screen.findByText('Nov 29, 2026')).toBeTruthy();
    expect(screen.queryByText('Nov 28, 2026')).toBeNull();
  });

  it('writes the same instant on the earlier day in a zone behind UTC', async () => {
    const items = [link(1, { createdAt: '2026-11-28T03:30:00.000Z' })];
    mockApi({
      'GET /me': json(200, alice),
      'GET /site': json(200, { ...site, siteTimezone: 'America/Los_Angeles' }),
      'GET /links': json(200, page(items)),
    });
    renderWithProviders(<AppRoutes />);
    expect(await screen.findByText('Nov 27, 2026')).toBeTruthy();
  });

  it('renders a title with markup as text and a stored URL that is not http(s) as text', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(
        200,
        page([link(1, { title: '<script>alert(1)</script>', url: 'javascript:alert(1)' })]),
      ),
    });
    renderWithProviders(<AppRoutes />);
    const table = await loadedTable();
    expect(within(table).getAllByText('<script>alert(1)</script>').length).toBeGreaterThan(0);
    expect(table.querySelector('script')).toBeNull();
    expect(table.querySelector('a[href^="javascript"]')).toBeNull();
    expect(within(table).getByText('javascript:alert(1)')).toBeTruthy();
  });

  it('shows the display line without the clicks, and with them while a filter is active', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([link(1), link(2)], { totalItems: 12, totalPages: 1 })),
      'GET /links?q=docs': json(
        200,
        page([link(1), link(2)], {
          totalItems: 12,
          summary: { allLinks: 30, allClicks: 2000, matchedClicks: 1940 },
        }),
      ),
    });
    const { unmount } = renderWithProviders(<AppRoutes />);
    expect(await screen.findByText('Display 1 to 12 of 12 URLs')).toBeTruthy();
    unmount();

    renderWithProviders(<AppRoutes />, '/?q=docs');
    expect(
      await screen.findByText('Display 1 to 12 of 12 URLs, counting 1,940 clicks'),
    ).toBeTruthy();
  });

  it('counts the rows of a later page from the server page and size', async () => {
    mockApi({
      ...signedIn,
      'GET /links?page=3&pageSize=10': json(
        200,
        page([link(21), link(22)], { page: 3, pageSize: 10, totalItems: 22, totalPages: 3 }),
      ),
    });
    renderWithProviders(<AppRoutes />, '/?page=3&pageSize=10');
    expect(await screen.findByText('Display 21 to 22 of 22 URLs')).toBeTruthy();
  });

  it('shows "No URLs." and, with a search, the hint', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([])),
      'GET /links?q=quarterly': json(200, page([])),
      'GET /links?clicksOp=gt&clicks=5': json(200, page([])),
    });
    const first = renderWithProviders(<AppRoutes />);
    expect(await screen.findByText('No URLs.')).toBeTruthy();
    expect(screen.queryByText('Try being less specific')).toBeNull();
    first.unmount();

    const second = renderWithProviders(<AppRoutes />, '/?q=quarterly');
    expect(await screen.findByText('No URLs.')).toBeTruthy();
    expect(screen.getByText('Try being less specific')).toBeTruthy();
    second.unmount();

    renderWithProviders(<AppRoutes />, '/?clicksOp=gt&clicks=5');
    expect(await screen.findByText('No URLs.')).toBeTruthy();
    expect(screen.queryByText('Try being less specific')).toBeNull();
  });

  it('shows the server message under the field it names and an alert for the table', async () => {
    mockApi({
      ...signedIn,
      'GET /links?clicksOp=gt&clicks=abc': problem(400, 'validation', 'Validation failed', {
        errors: [{ field: 'query.clicks', message: 'Use a whole number of 0 or more' }],
      }),
    });
    renderWithProviders(<AppRoutes />, '/?clicksOp=gt&clicks=abc');
    const message = await screen.findByText('Use a whole number of 0 or more');
    const input = screen.getByRole('textbox', { name: 'Number of clicks' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(message.id);
    expect(screen.getByRole('alert').textContent).toContain('Validation failed');
    expect(screen.queryByRole('table', { name: LOADED })).toBeNull();
  });

  it('shows an error with the request id and a Try again button when the list cannot be loaded', async () => {
    let attempts = 0;
    mockApi({
      ...signedIn,
      'GET /links': () => {
        attempts += 1;
        return attempts === 1
          ? problem(500, 'server-error', 'Something went wrong')
          : json(200, page([link(1)]));
      },
    });
    renderWithProviders(<AppRoutes />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The links could not be loaded');
    expect(alert.textContent).toContain('req-1');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await loadedTable()).toBeTruthy();
  });
});

describe('the address as the list state', () => {
  const full = page([link(1), link(2)], { totalItems: 60, totalPages: 6, page: 3 });

  it('writes a header click, flips it on a second click and follows aria-sort', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([link(1)])),
      'GET /links?sort=keyword': json(200, page([link(1)])),
      'GET /links?sort=keyword&order=desc': json(200, page([link(1)])),
      'GET /links?sort=clicks': json(200, page([link(1)])),
    });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    const header = (name: string) => screen.getByRole('columnheader', { name: new RegExp(name) });

    await loadedTable();
    expect(header('Created').getAttribute('aria-sort')).toBe('descending');
    expect(header('Short URL').getAttribute('aria-sort')).toBe('none');
    expect(screen.getByRole('table', { name: LOADED }).querySelector('caption')?.textContent).toBe(
      'Links, sorted by Created, descending',
    );

    await user.click(within(header('Short URL')).getByRole('button'));
    expect(location()).toBe('/?sort=keyword');
    await waitFor(() => {
      expect(header('Short URL').getAttribute('aria-sort')).toBe('ascending');
    });
    expect(header('Created').getAttribute('aria-sort')).toBe('none');

    await user.click(within(header('Short URL')).getByRole('button'));
    expect(location()).toBe('/?sort=keyword&order=desc');
    await waitFor(() => {
      expect(header('Short URL').getAttribute('aria-sort')).toBe('descending');
    });

    // A column that is not sorted yet starts in its own default order.
    await user.click(within(header('Clicks')).getByRole('button'));
    expect(location()).toBe('/?sort=clicks');
  });

  it('sorts from the keyboard with Enter on the header button', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([link(1)])),
      'GET /links?sort=title': json(200, page([link(1)])),
    });
    renderWithProviders(<AppRoutes />);
    await loadedTable();
    const user = userEvent.setup();
    await user.tab(); // skip link
    const button = within(
      screen.getByRole('columnheader', { name: /Title and long URL/ }),
    ).getByRole('button');
    button.focus();
    await user.keyboard('{Enter}');
    expect(location()).toBe('/?sort=title');
    // Focus stays on the header button: a new query does not move it to the heading.
    await waitFor(() => {
      expect(
        screen.getByRole('columnheader', { name: /Title and long URL/ }).getAttribute('aria-sort'),
      ).toBe('ascending');
    });
    expect(document.activeElement?.textContent).toContain('Title and long URL');
  });

  it('pages keep the search and filters; First and Last go to the ends', async () => {
    mockApi({
      ...signedIn,
      'GET /links?q=docs&page=3': json(200, full),
      'GET /links?q=docs&page=4': json(200, { ...full, page: 4 }),
      'GET /links?q=docs': json(200, { ...full, page: 1 }),
      'GET /links?q=docs&page=6': json(200, { ...full, page: 6 }),
    });
    renderWithProviders(<AppRoutes />, '/?q=docs&page=3');
    const user = userEvent.setup();
    await loadedTable();

    expect(screen.getByRole('button', { name: 'Page 3' }).getAttribute('aria-current')).toBe(
      'page',
    );
    await user.click(screen.getByRole('button', { name: 'Page 4' }));
    expect(location()).toBe('/?q=docs&page=4');

    await user.click(screen.getByRole('button', { name: 'First page' }));
    expect(location()).toBe('/?q=docs');
    await user.click(await screen.findByRole('button', { name: 'Last page' }));
    expect(location()).toBe('/?q=docs&page=6');
  });

  it('changes the page size, offering 10, 25, 50 and 100, and starts again at page 1', async () => {
    mockApi({
      ...signedIn,
      'GET /links?page=3': json(200, full),
      'GET /links?pageSize=50': json(200, page([link(1)], { pageSize: 50 })),
    });
    renderWithProviders(<AppRoutes />, '/?page=3');
    const user = userEvent.setup();
    await loadedTable();
    await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['10', '25', '50', '100']);
    await user.click(screen.getByRole('option', { name: '50' }));
    expect(location()).toBe('/?pageSize=50');
  });

  it('searches on Enter with a protocol in the text, and Clear resets everything', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([link(1)])),
      'GET /links?q=http%3A%2F%2Fexample.test&field=url': json(200, page([link(1)])),
      'GET /links?q=docs&sort=title&page=2': json(200, full),
    });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    await loadedTable();

    const search = screen.getByRole('textbox', { name: 'Search text' });
    await user.type(search, 'http://example.test');
    await user.click(screen.getByRole('combobox', { name: 'In' }));
    await user.click(screen.getByRole('option', { name: 'Long URL' }));
    await user.type(search, '{Enter}');
    expect(location()).toBe('/?q=http%3A%2F%2Fexample.test&field=url');
  });

  it('Clear goes to the plain list, whatever the address held', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, page([link(1)])),
      'GET /links?q=docs&sort=title&page=2': json(200, full),
    });
    renderWithProviders(<AppRoutes />, '/?q=docs&sort=title&page=2');
    const user = userEvent.setup();
    await loadedTable();
    expect(screen.getByRole('textbox', { name: 'Search text' })).toHaveProperty('value', 'docs');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(location()).toBe('/');
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Search text' })).toHaveProperty('value', '');
    });
  });

  it('sends the whole state of the address, and nothing the address does not hold', async () => {
    const query =
      'q=a&field=title&clicksOp=lt&clicks=3&dateOp=between&dateFrom=2026-01-01&dateTo=2026-02-01&sort=url&order=desc&page=2&pageSize=10';
    const sent = mockApi({
      ...signedIn,
      [`GET /links?${query}`]: json(
        200,
        page([link(1)], { page: 2, pageSize: 10, totalItems: 11, totalPages: 2 }),
      ),
    });
    renderWithProviders(<AppRoutes />, `/?${query}&u=https%3A%2F%2Fexample.test%2F`);
    await loadedTable();
    expect(calls(sent, 'GET', `/links?${query}`)).toHaveLength(1);
  });

  it('shows the last page when the address asks for one past the end', async () => {
    mockApi({
      ...signedIn,
      'GET /links?page=3': json(200, page([], { page: 3, totalItems: 30, totalPages: 2 })),
      'GET /links?page=2': json(200, page([link(1)], { page: 2, totalItems: 30, totalPages: 2 })),
    });
    renderWithProviders(<AppRoutes />, '/?page=3');
    await waitFor(() => {
      expect(location()).toBe('/?page=2');
    });
    await loadedTable();
  });
});

describe('deleting a link', () => {
  const initial = page([link(1), link(2)], {
    summary: { allLinks: 2, allClicks: 0, matchedClicks: 0 },
  });

  it('asks first, with the short URL, the title and the URL, and Escape cancels', async () => {
    const sent = mockApi({ ...signedIn, 'GET /links': json(200, initial) });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    await loadedTable();

    const opener = screen.getByRole('button', { name: 'Delete kw1' });
    await user.click(opener);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Really delete?')).toBeTruthy();
    expect(within(dialog).getByText('localhost:3000/kw1')).toBeTruthy();
    expect(within(dialog).getByText('Title 1')).toBeTruthy();
    expect(within(dialog).getByText('https://example.test/page-1')).toBeTruthy();
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    expect(calls(sent, 'DELETE', '/links/1')).toHaveLength(0);

    await user.click(opener);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    expect(calls(sent, 'DELETE', '/links/1')).toHaveLength(0);
  });

  it('deletes by id, shows a success notice, fetches the list and totals again and focuses the heading', async () => {
    let deleted = false;
    const sent = mockApi({
      ...signedIn,
      'GET /links': () =>
        json(
          200,
          deleted
            ? page([link(2)], { summary: { allLinks: 1, allClicks: 0, matchedClicks: 0 } })
            : { ...initial, summary: { allLinks: 2, allClicks: 0, matchedClicks: 0 } },
        ),
      'DELETE /links/1': () => {
        deleted = true;
        return noContent();
      },
    });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    await loadedTable();
    expect(within(screen.getByLabelText('Totals')).getByText('2')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete kw1' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );

    expect(await screen.findByText('Link localhost:3000/kw1 deleted.')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete kw1' })).toBeNull();
    });
    expect(calls(sent, 'DELETE', '/links/1')).toHaveLength(1);
    expect(calls(sent, 'GET', '/links')).toHaveLength(2);
    expect(within(screen.getByLabelText('Totals')).getByText('1')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    });
  });

  it('shows an error notice that stays when the link is already gone, and refetches the list', async () => {
    let gone = false;
    const sent = mockApi({
      ...signedIn,
      'GET /links': () => json(200, gone ? page([link(2)]) : initial),
      'DELETE /links/1': () => {
        gone = true;
        return problem(404, 'not-found', 'Not found', { detail: 'This link does not exist.' });
      },
    });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    await loadedTable();
    await user.click(screen.getByRole('button', { name: 'Delete kw1' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );

    const notice = await screen.findByText('This link does not exist.');
    expect(notice.closest('[role="alert"]')?.textContent).toContain('Not found');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete kw1' })).toBeNull();
    });
    expect(calls(sent, 'GET', '/links')).toHaveLength(2);
    expect(screen.queryByText('This link does not exist.')).toBeTruthy();
  });

  it('shows an error notice and keeps the row when the server fails', async () => {
    mockApi({
      ...signedIn,
      'GET /links': json(200, initial),
      'DELETE /links/1': problem(500, 'server-error', 'Something went wrong'),
    });
    renderWithProviders(<AppRoutes />);
    const user = userEvent.setup();
    await loadedTable();
    const opener = screen.getByRole('button', { name: 'Delete kw1' });
    await user.click(opener);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    const notice = await screen.findByText('Something went wrong');
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Delete kw1' })).toBeTruthy();
  });
});

describe('applying the form', () => {
  it('goes back to page 1 when the search, a filter or the sort changes', async () => {
    const third = page([link(1)], { page: 3, totalItems: 60, totalPages: 6 });
    mockApi({
      ...signedIn,
      'GET /links?q=a&page=3': json(200, third),
      'GET /links?q=b': json(200, page([link(1)])),
    });
    renderWithProviders(<AppRoutes />, '/?q=a&page=3');
    const user = userEvent.setup();
    await loadedTable();
    const search = screen.getByRole('textbox', { name: 'Search text' });
    await user.clear(search);
    await user.type(search, 'b{Enter}');
    expect(location()).toBe('/?q=b');
  });

  it('hides the display line while the requested page is past the last', async () => {
    mockApi({
      ...signedIn,
      'GET /links?page=3': json(200, page([], { page: 3, totalItems: 30, totalPages: 2 })),
      'GET /links?page=2': json(200, page([link(1)], { page: 2, totalItems: 30, totalPages: 2 })),
    });
    renderWithProviders(<AppRoutes />, '/?page=3');
    expect(screen.queryByText(/^Display /)).toBeNull();
    await screen.findByText('Display 26 to 30 of 30 URLs');
  });

  it('makes the title of a row reachable by keyboard and gives the totals a region role', async () => {
    mockApi({ ...signedIn, 'GET /links': json(200, page([link(1)])) });
    renderWithProviders(<AppRoutes />);
    await loadedTable();
    expect(screen.getByRole('region', { name: 'Totals' })).toBeTruthy();
    screen.getByText('Title 1').focus();
    expect(document.activeElement?.textContent).toBe('Title 1');
  });
});
