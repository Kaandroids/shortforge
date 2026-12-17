import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
} from '../test/render.js';
import { asciiHostOf } from './display.js';
import { linkDetailPanels } from './panels.js';
import { countCodePoints, facebookUrl, twitterUrl } from './ShareBox.js';

function link(overrides: Partial<LinkBody> = {}): LinkBody {
  return {
    id: 7,
    keyword: 'docs',
    url: 'https://example.test/documentation',
    title: 'Product documentation',
    shortUrl: 'http://localhost:3000/docs',
    clickCount: 1412,
    createdAt: '2026-11-28T10:41:00.000Z',
    updatedAt: '2026-12-03T16:12:00.000Z',
    createdBy: { id: alice.id, username: 'alice' },
    ...overrides,
  };
}

const base = {
  'GET /me': json(200, alice),
  'GET /site': json(200, site),
  'GET /links/7': json(200, link()),
};

const listAnswer = {
  items: [],
  page: 1,
  pageSize: 25,
  totalItems: 0,
  totalPages: 0,
  summary: { allLinks: 0, allClicks: 0, matchedClicks: 0 },
};

// The statistics panel registers itself; these tests are about the page, so the slot starts empty.
const registered = [...linkDetailPanels];
beforeEach(() => {
  linkDetailPanels.length = 0;
});
afterEach(() => {
  linkDetailPanels.splice(0, linkDetailPanels.length, ...registered);
});

describe('the link detail page', () => {
  it('shows the short URL, the long URL, the facts and a Copy button', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'localhost:3000/docs' }),
    ).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Short URL' }).value).toBe(
      'http://localhost:3000/docs',
    );
    const longUrl = screen.getByRole('link', { name: 'https://example.test/documentation' });
    expect(longUrl.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText('Product documentation')).toBeTruthy();
    expect(screen.getByText('Nov 28, 2026, 11:41 AM by alice')).toBeTruthy();
    expect(screen.getByText('1,412')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View statistics' }).getAttribute('href')).toBe(
      '/links/7#stats',
    );
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(document.title).toBe('localhost:3000/docs · My links');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('shows "a deleted user" and the URL in place of a missing title', async () => {
    mockApi({ ...base, 'GET /links/7': json(200, link({ createdBy: null, title: null })) });
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(await screen.findByText(/by a deleted user/)).toBeTruthy();
    expect(screen.getByText('No title')).toBeTruthy();
  });

  it('shows the punycode form next to a Unicode host', async () => {
    mockApi({
      ...base,
      'GET /links/7': json(200, link({ url: 'https://bücher.example/neu' })),
    });
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(await screen.findByText('Shown in browsers as xn--bcher-kva.example')).toBeTruthy();
  });

  it('shows no punycode line for an ASCII host', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/links/7');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/Shown in browsers as/)).toBeNull();
  });

  it('shows the share box with plain outbound links and a counter, and no Tumblr or bookmarklet', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    const box = (await screen.findByRole('heading', { name: 'Share' })).closest('section');
    expect(box?.getAttribute('id')).toBe('share');
    const text = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Tweet text' });
    expect(text.value).toBe('Product documentation http://localhost:3000/docs');
    expect(screen.getByText('48 / 280')).toBeTruthy();
    const twitter = screen.getByRole('link', { name: 'Share with Twitter' });
    const facebook = screen.getByRole('link', { name: 'Share with Facebook' });
    for (const anchor of [twitter, facebook]) {
      expect(anchor.tagName).toBe('A');
      expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
      expect(anchor.getAttribute('target')).toBe('_blank');
    }
    expect(facebook.getAttribute('href')).toBe(
      'https://www.facebook.com/sharer/sharer.php?u=http%3A%2F%2Flocalhost%3A3000%2Fdocs',
    );
    expect(screen.queryByText(/tumblr/i)).toBeNull();
    expect(screen.queryByText(/bookmarklet/i)).toBeNull();
    // Editing the text changes the counter and the Twitter address.
    await user.clear(text);
    await user.type(text, 'Hi & bye');
    expect(screen.getByText('8 / 280')).toBeTruthy();
    expect(twitter.getAttribute('href')).toBe(
      'https://twitter.com/intent/tweet?text=Hi%20%26%20bye',
    );
  });

  it('warns when the tweet text is over 280 characters', async () => {
    mockApi({ ...base, 'GET /links/7': json(200, link({ title: 'x'.repeat(300) })) });
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(await screen.findByText(/\/ 280 \(too long for a tweet\)/)).toBeTruthy();
  });

  it('shows the empty statistics slot, and the panels registered in panels.tsx in order', async () => {
    mockApi(base);
    const first = renderWithProviders(<AppRoutes />, '/links/7');
    const stats = (await screen.findByRole('heading', { name: 'Statistics' })).closest('section');
    expect(stats?.getAttribute('id')).toBe('stats');
    expect(within(stats as HTMLElement).getByText('Statistics will appear here.')).toBeTruthy();
    first.unmount();

    linkDetailPanels.push(
      { id: 'b', order: 20, render: (found) => <p>second for {found.keyword}</p> },
      { id: 'a', order: 10, render: () => <p>first</p> },
    );
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/links/7');
    const section = (await screen.findByRole('heading', { name: 'Statistics' })).closest(
      'section',
    ) as HTMLElement;
    await within(section).findByText('first');
    const text = section.textContent;
    expect(text?.indexOf('first')).toBeLessThan(text?.indexOf('second for docs') ?? -1);
    expect(within(section).queryByText('Statistics will appear here.')).toBeNull();
  });

  it('shows "Link not found" with a link to the list when the link does not exist', async () => {
    mockApi({ ...base, 'GET /links/7': problem(404, 'not-found', 'Not found') });
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(await screen.findByRole('heading', { level: 1, name: 'Link not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Back to links' }).getAttribute('href')).toBe('/');
  });

  it('shows "Link not found" for a malformed id without asking the API', async () => {
    const calls = mockApi({ 'GET /me': json(200, alice), 'GET /site': json(200, site) });
    renderWithProviders(<AppRoutes />, '/links/abc');
    expect(await screen.findByRole('heading', { level: 1, name: 'Link not found' })).toBeTruthy();
    expect(calls.some((call) => call.path.startsWith('/links'))).toBe(false);
  });

  it('shows an error with the request id and loads again on "Try again"', async () => {
    let answers = 0;
    mockApi({
      ...base,
      'GET /links/7': () => {
        answers += 1;
        return answers === 1 ? problem(500, 'internal', 'Server error') : json(200, link());
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(await screen.findByText('req-1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'localhost:3000/docs' }),
    ).toBeTruthy();
  });

  it('leads back to the list as it was left', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, {
      pathname: '/links/7',
      state: { listSearch: '?q=docs&page=2' },
    });
    const back = await screen.findByRole('link', { name: '← Back to links' });
    expect(back.getAttribute('href')).toBe('/?q=docs&page=2');
  });

  it('edits the link with the edit dialog and shows the new values', async () => {
    let current = link();
    const calls = mockApi({
      ...base,
      'GET /links/7': () => json(200, current),
      'PATCH /links/7': (call) => {
        current = link({
          ...(call.body as Partial<LinkBody>),
          updatedAt: '2026-12-10T08:00:00.000Z',
        });
        return json(200, current);
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit link' });
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'New title');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('New title')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(calls.filter((call) => call.path === '/links/7' && call.method === 'GET')).toHaveLength(
      2,
    );
  });

  it('shows the new short URL in the tweet text after a rename', async () => {
    let current = link();
    mockApi({
      ...base,
      'GET /links/7': () => json(200, current),
      'PATCH /links/7': () => {
        current = link({
          keyword: 'renamed',
          shortUrl: 'http://localhost:3000/renamed',
          updatedAt: '2026-12-10T08:00:00.000Z',
        });
        return json(200, current);
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    expect(
      (await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Tweet text' })).value,
    ).toContain('/docs');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit link' });
    const keyword = within(dialog).getByRole('textbox', { name: 'Short keyword' });
    await user.clear(keyword);
    await user.type(keyword, 'renamed');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Tweet text' }).value).toBe(
        'Product documentation http://localhost:3000/renamed',
      );
    });
  });

  it('keeps the list query when "View statistics" is followed', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, {
      pathname: '/links/7',
      state: { listSearch: '?q=docs' },
    });
    await user.click(await screen.findByRole('link', { name: 'View statistics' }));
    expect(screen.getByTestId('location').getAttribute('data-state')).toBe(
      JSON.stringify({ listSearch: '?q=docs' }),
    );
    expect(screen.getByRole('link', { name: '\u2190 Back to links' }).getAttribute('href')).toBe(
      '/?q=docs',
    );
  });

  it('does not crash on a malformed hash', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/links/7#%E0');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'localhost:3000/docs' }),
    ).toBeTruthy();
  });

  it('titles the document by state: loading, not found, failed, and the short URL', async () => {
    mockApi({ ...base, 'GET /links/7': problem(404, 'not-found', 'Not found') });
    const missing = renderWithProviders(<AppRoutes />, '/links/7');
    await screen.findByRole('heading', { level: 1, name: 'Link not found' });
    expect(document.title).toBe('Link not found · My links');
    missing.unmount();

    mockApi({ ...base, 'GET /links/7': problem(500, 'internal', 'Server error') });
    const failed = renderWithProviders(<AppRoutes />, '/links/7');
    await screen.findByText('req-1');
    expect(document.title).toBe('The link could not be loaded · My links');
    failed.unmount();

    mockApi({ ...base, 'GET /links/7': () => new Promise<Response>(() => undefined) });
    renderWithProviders(<AppRoutes />, '/links/7');
    await screen.findByText('Loading the link');
    await waitFor(() => {
      expect(document.title).toBe('Loading the link · My links');
    });
  });

  it('asks before deleting (Escape cancels), then deletes and goes back to the list', async () => {
    const calls = mockApi({
      ...base,
      'DELETE /links/7': noContent,
      'GET /links': json(200, listAnswer),
      'GET /links?q=docs': json(200, listAnswer),
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, {
      pathname: '/links/7',
      state: { listSearch: '?q=docs' },
    });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('localhost:3000/docs')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const again = await screen.findByRole('alertdialog');
    await user.click(within(again).getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/?q=docs');
    });
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
    expect(await screen.findByText('Link localhost:3000/docs deleted.')).toBeTruthy();
  });

  it('shows "Link not found" when a delete finds the link already gone', async () => {
    let gone = false;
    mockApi({
      ...base,
      'GET /links/7': () => (gone ? problem(404, 'not-found', 'Not found') : json(200, link())),
      'DELETE /links/7': () => {
        gone = true;
        return problem(404, 'not-found', 'Not found');
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Link not found' })).toBeTruthy();
  });

  it('moves focus to the "Link not found" heading when the link turns out to be gone', async () => {
    let gone = false;
    mockApi({
      ...base,
      'GET /links/7': () => (gone ? problem(404, 'not-found', 'Not found') : json(200, link())),
      'DELETE /links/7': () => {
        gone = true;
        return problem(404, 'not-found', 'Not found');
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/links/7');
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Link not found' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('marks Links as the active navigation entry', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/links/7');
    await screen.findByRole('heading', { level: 1, name: 'localhost:3000/docs' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Links' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });
});

describe('the share addresses', () => {
  it('encode a text with & and # and a short URL', () => {
    expect(twitterUrl('A & B #1')).toBe('https://twitter.com/intent/tweet?text=A%20%26%20B%20%231');
    expect(facebookUrl('https://sho.rt/a?b=1&c=2')).toBe(
      'https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fsho.rt%2Fa%3Fb%3D1%26c%3D2',
    );
  });

  it('count code points, not UTF-16 units', () => {
    expect(countCodePoints('ab')).toBe(2);
    expect(countCodePoints('😀😀')).toBe(2);
  });
});

describe('asciiHostOf', () => {
  it('gives the punycode host of a Unicode host only', () => {
    expect(asciiHostOf('https://bücher.example/neu')).toBe('xn--bcher-kva.example');
    expect(asciiHostOf('https://用户@例え.jp:8080/p')).toBe('xn--r8jz45g.jp');
    expect(asciiHostOf('https://example.com/ü')).toBeUndefined();
    expect(asciiHostOf('https://xn--bcher-kva.example/')).toBeUndefined();
    expect(asciiHostOf('https://[::1]/ü')).toBeUndefined();
  });
});
