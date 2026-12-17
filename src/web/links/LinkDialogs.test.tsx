import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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

function link(id: number, overrides: Partial<LinkBody> = {}): LinkBody {
  return {
    id,
    keyword: `kw${id}`,
    url: `https://example.test/page-${id}`,
    title: `Title ${id}`,
    shortUrl: `http://localhost:3000/kw${id}`,
    clickCount: 412,
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:00:00.000Z',
    createdBy: { id: alice.id, username: 'alice' },
    ...overrides,
  };
}

function listPage(items: LinkBody[]) {
  return {
    items,
    page: 1,
    pageSize: 25,
    totalItems: items.length,
    totalPages: 1,
    summary: { allLinks: items.length, allClicks: 0, matchedClicks: 0 },
  };
}

const base = {
  'GET /me': json(200, alice),
  'GET /site': json(200, site),
  'GET /links': json(200, listPage([link(1)])),
};

const posts = (all: Call[]) => all.filter((call) => call.method === 'POST');
const patches = (all: Call[]) => all.filter((call) => call.method === 'PATCH');

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Add link' }));
  return screen.findByRole('dialog', { name: 'Add link' });
}

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Edit kw1' }));
  return screen.findByRole('dialog', { name: 'Edit link' });
}

describe('the create dialog', () => {
  it('shows an inline error and sends nothing for an empty URL', async () => {
    const calls = mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    expect(await within(dialog).findByText('Enter the long URL')).toBeTruthy();
    expect(
      within(dialog)
        .getByRole('textbox', { name: /Long URL/ })
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(posts(calls)).toHaveLength(0);
  });

  it('refuses an invalid URL without a request', async () => {
    const calls = mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'ftp://x.test');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    expect(await within(dialog).findByText(/Use an address that starts with http/)).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('sends a scheme-less URL as https:// and leaves an empty keyword and title out', async () => {
    const calls = mockApi({ ...base, 'POST /links': json(201, link(2)) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    await within(dialog).findByText('Link created');
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]?.body).toEqual({ url: 'https://example.test/a' });
  });

  it('sends a keyword and a title when given; the button is busy while the request runs', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = mockApi({
      ...base,
      'POST /links': async () => {
        await gate;
        return json(201, link(2));
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.type(within(dialog).getByRole('textbox', { name: /Custom keyword/ }), 'docs');
    await user.type(within(dialog).getByRole('textbox', { name: /Title/ }), 'My docs');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: 'Shorten' }).getAttribute('aria-busy'),
      ).toBe('true');
    });
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    release();
    await within(dialog).findByText('Link created');
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]?.body).toEqual({
      url: 'https://example.test/a',
      keyword: 'docs',
      title: 'My docs',
    });
  });

  it('shows the short URL with Copy and Copied!, a link to the details, and refetches the list', async () => {
    const calls = mockApi({ ...base, 'POST /links': json(201, link(2)) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    await within(dialog).findByText('Link created');
    expect(within(dialog).getByText('localhost:3000/kw2')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(await within(dialog).findByRole('button', { name: 'Copied!' })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe('http://localhost:3000/kw2');
    expect(within(dialog).getByRole('link', { name: 'Open details' }).getAttribute('href')).toBe(
      '/links/2',
    );
    // The list is fetched again, never prepended.
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/links' && call.method === 'GET').length).toBe(
        2,
      );
    });
  });

  it('says so when the URL already has a short link, and shows that link', async () => {
    mockApi({
      ...base,
      'POST /links': json(200, link(7, { keyword: 'old', shortUrl: 'http://localhost:3000/old' })),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    expect(await within(dialog).findByText('This URL already has a short link')).toBeTruthy();
    expect(within(dialog).getByText('localhost:3000/old')).toBeTruthy();
    expect(within(dialog).queryByText('Link created')).toBeNull();
  });

  it('shows a taken keyword beside its field and keeps the input', async () => {
    mockApi({
      ...base,
      'POST /links': problem(409, 'conflict', 'Conflict', {
        errors: [{ field: 'body.keyword', message: 'This keyword is already taken' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.type(within(dialog).getByRole('textbox', { name: /Custom keyword/ }), 'docs');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    expect(await within(dialog).findByText('This keyword is already taken')).toBeTruthy();
    const keyword = within(dialog).getByRole('textbox', { name: /Custom keyword/ });
    expect(keyword).toHaveProperty('value', 'docs');
    expect(keyword.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByRole('textbox', { name: /Long URL/ })).toHaveProperty(
      'value',
      'example.test/a',
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(keyword);
    });
  });

  it('shows the rule named by the server for a reserved keyword', async () => {
    mockApi({
      ...base,
      'POST /links': problem(400, 'validation', 'Validation failed', {
        errors: [{ field: 'body.keyword', message: 'This keyword is reserved' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.type(within(dialog).getByRole('textbox', { name: /Custom keyword/ }), 'Admin');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    expect(await within(dialog).findByText('This keyword is reserved')).toBeTruthy();
  });

  it('shows the retry time of a 429 in the dialog and keeps the form', async () => {
    mockApi({
      ...base,
      'POST /links': problem(429, 'rate-limited', 'Too many requests', { retryAfter: 45 }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('Too many links created. Try again in 1 minute.');
    expect(within(dialog).getByRole('button', { name: 'Shorten' })).toBeTruthy();
  });

  it('starts afresh on each opening: no input and no result from the last one', async () => {
    mockApi({ ...base, 'POST /links': json(201, link(2)) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    let dialog = await openAdd(user);
    await user.type(within(dialog).getByRole('textbox', { name: /Long URL/ }), 'example.test/a');
    await user.click(within(dialog).getByRole('button', { name: 'Shorten' }));
    await within(dialog).findByText('Link created');
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    dialog = await openAdd(user);
    expect(within(dialog).queryByText('Link created')).toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /Long URL/ })).toHaveProperty('value', '');
  });

  it('closes with Escape and returns focus to the Add link button', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const opener = await screen.findByRole('button', { name: 'Add link' });
    await openAdd(user);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });
});

describe('the edit dialog', () => {
  it('opens with the stored values and the created line, without a warning', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    expect(within(dialog).getByRole('textbox', { name: 'Short keyword' })).toHaveProperty(
      'value',
      'kw1',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Long URL' })).toHaveProperty(
      'value',
      'https://example.test/page-1',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Title' })).toHaveProperty(
      'value',
      'Title 1',
    );
    expect(within(dialog).getByText(/by alice · 412 clicks \(kept\)/)).toBeTruthy();
    expect(within(dialog).queryByText(/stops working/)).toBeNull();
  });

  it('warns only when the keyword differs from the stored one', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    const keyword = within(dialog).getByRole('textbox', { name: 'Short keyword' });
    await user.type(keyword, '-v2');
    expect(
      await within(dialog).findByText(
        'The keyword changed. Click history stays with this link, but http://localhost:3000/kw1 stops working.',
      ),
    ).toBeTruthy();
    await user.clear(keyword);
    await user.type(keyword, 'kw1');
    expect(within(dialog).queryByText(/stops working/)).toBeNull();
  });

  it('announces the keyword warning once, through its status wrapper', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Short keyword' }), '-v2');
    const text = await within(dialog).findByText(/stops working/);
    // One live region, the wrapper; the alert inside it does not announce a second time.
    const regions = within(dialog).getAllByRole('status');
    expect(regions).toHaveLength(1);
    expect(regions[0]?.contains(text)).toBe(true);
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(text.closest('[role="none"]')).not.toBeNull();
  });

  it('sends only the changed fields, shows "Link updated", closes and refetches', async () => {
    const calls = mockApi({
      ...base,
      'PATCH /links/1': json(200, link(1, { keyword: 'kw1-v2' })),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    const keyword = within(dialog).getByRole('textbox', { name: 'Short keyword' });
    await user.clear(keyword);
    await user.type(keyword, 'kw1-v2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Link updated')).toBeTruthy();
    expect(patches(calls)[0]?.body).toEqual({ keyword: 'kw1-v2' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/links' && call.method === 'GET').length).toBe(
        2,
      );
    });
  });

  it('sends https:// for a scheme-less URL, and null for an emptied title', async () => {
    const calls = mockApi({ ...base, 'PATCH /links/1': json(200, link(1)) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    const url = within(dialog).getByRole('textbox', { name: 'Long URL' });
    await user.clear(url);
    await user.type(url, 'example.test/new');
    await user.clear(within(dialog).getByRole('textbox', { name: 'Title' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByText('Link updated');
    expect(patches(calls)[0]?.body).toEqual({ url: 'https://example.test/new', title: null });
  });

  it('refuses an empty URL without a request', async () => {
    const calls = mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    await user.clear(within(dialog).getByRole('textbox', { name: 'Long URL' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Enter the long URL')).toBeTruthy();
    expect(patches(calls)).toHaveLength(0);
  });

  it('an unchanged save sends {} and succeeds', async () => {
    const calls = mockApi({ ...base, 'PATCH /links/1': json(200, link(1)) });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Link updated')).toBeTruthy();
    expect(patches(calls)[0]?.body).toEqual({});
  });

  it('Cancel discards the input', async () => {
    const calls = mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    let dialog = await openEdit(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Short keyword' }), 'zzz');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(patches(calls)).toHaveLength(0);
    dialog = await openEdit(user);
    expect(within(dialog).getByRole('textbox', { name: 'Short keyword' })).toHaveProperty(
      'value',
      'kw1',
    );
  });

  it('shows a 409 on the keyword and on the URL beside their fields', async () => {
    mockApi({
      ...base,
      'PATCH /links/1': problem(409, 'conflict', 'Conflict', {
        errors: [{ field: 'url', message: 'Another link already has this long URL' }],
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    const url = within(dialog).getByRole('textbox', { name: 'Long URL' });
    await user.clear(url);
    await user.type(url, 'https://other.test/x');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Another link already has this long URL')).toBeTruthy();
    expect(url.getAttribute('aria-invalid')).toBe('true');
    expect(url).toHaveProperty('value', 'https://other.test/x');
  });

  it('shows a not found error notification that stays, closes and refetches', async () => {
    const calls = mockApi({
      ...base,
      'PATCH /links/1': problem(404, 'not-found', 'Not found'),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />);
    const dialog = await openEdit(user);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const notice = await screen.findByText('Not found.');
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // The opener's row is gone with the link: focus goes to the heading.
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Links' }));
    });
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/links' && call.method === 'GET').length).toBe(
        2,
      );
    });
  });
});
