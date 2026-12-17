import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays } from '../../shared/days.js';
import type { LinkBody } from '../../shared/links.js';
import type { LinkStats } from '../../shared/stats.js';
import { linkDetailPanels } from '../links/panels.js';
import { AppRoutes } from '../app/App.js';
import { alice, json, mockApi, problem, renderWithProviders, site } from '../test/render.js';
import { LinkStatsPanel } from './LinkStatsPanel.js';

configure({ asyncUtilTimeout: 5000 });
beforeAll(async () => {
  await Promise.all([import('./charts/ClicksChart.js'), import('./charts/BreakdownChart.js')]);
}, 60_000);

const TODAY = '2026-12-14';

const link: LinkBody = {
  id: 7,
  keyword: 'abc',
  url: 'https://example.com/reports/2026/q3',
  title: 'Quarterly report',
  shortUrl: 'https://sho.rt/abc',
  clickCount: 8,
  createdAt: '2026-09-02T10:00:00.000Z',
  updatedAt: '2026-09-02T10:00:00.000Z',
  createdBy: { id: alice.id, username: 'alice' },
};

function answer(overrides: Partial<LinkStats> = {}): LinkStats {
  const figure = (n: number) => ({ hits: n, average: n / 7 });
  return {
    link: {
      id: 7,
      keyword: 'abc',
      shortUrl: link.shortUrl,
      url: link.url,
      title: link.title,
      createdAt: link.createdAt,
    },
    timezone: 'Europe/Berlin',
    range: { from: addDays(TODAY, -29), to: TODAY, granularity: 'day' },
    total: 1284,
    series: Array.from({ length: 30 }, (_, i) => ({
      date: addDays(TODAY, i - 29),
      count: i === 12 ? 41 : 3,
    })),
    last24Hours: Array.from({ length: 24 }, (_, i) => ({
      hour: `2026-12-${i < 12 ? '13' : '14'}T${String((i + 12) % 24).padStart(2, '0')}:00:00.000Z`,
      count: 0,
    })),
    summary: {
      ranges: { '24h': figure(12), '7d': figure(80), '30d': figure(382), all: figure(1284) },
      createdAt: link.createdAt,
      bestDay: { date: addDays(TODAY, 12 - 29), count: 41 },
    },
    countries: { items: [{ code: 'DE', name: 'Germany', count: 5 }], other: 0, unknown: 3 },
    referrers: {
      items: [
        { host: 'news.example.org', count: 310 },
        { host: 't.co', count: 142 },
      ],
      other: 88,
      direct: 744,
      referred: 540,
    },
    breakdownFrom: { date: '2026-11-15', retentionDays: 180 },
    ...overrides,
  };
}

const stats = 'GET /links/7/stats';

function open(route: string, routes: Parameters<typeof mockApi>[0], publicStats = false) {
  const calls = mockApi({ 'GET /site': json(200, { ...site, publicStats }), ...routes });
  const view = renderWithProviders(<LinkStatsPanel link={link} />, route);
  return { calls, ...view };
}

describe('LinkStatsPanel', () => {
  it('registers itself in the statistics slot of the detail page', async () => {
    expect(linkDetailPanels.map((panel) => [panel.id, panel.order])).toEqual([['stats', 10]]);
    mockApi({
      'GET /me': json(200, alice),
      'GET /site': json(200, site),
      'GET /links/7': json(200, link),
      [stats]: json(200, answer()),
    });
    renderWithProviders(<AppRoutes />, '/links/7#stats');
    const section = (await screen.findByRole('heading', { name: 'Statistics' })).closest(
      'section',
    ) as HTMLElement;
    expect(section.id).toBe('stats');
    expect(await within(section).findByRole('tab', { name: 'Traffic statistics' })).toBeDefined();
    // `#stats` is the page's own anchor: it is left alone.
    expect(screen.getByTestId('location').textContent).toBe('/links/7');
  });

  it('opens on 30 days by day with the figures, the zone and no edit control', async () => {
    const { calls } = open('/', { [stats]: json(200, answer()) });
    expect(await screen.findByText('1,284')).toBeDefined();
    expect(screen.getByRole('radio', { name: '30 days' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: 'Day' })).toHaveProperty('checked', true);
    expect(screen.getByText('Times in Europe/Berlin')).toBeDefined();
    expect(screen.getByText('Per day since creation')).toBeDefined();
    expect(screen.getByText('Best day · 41 clicks')).toBeDefined();
    expect(
      await screen.findByRole('img', { name: 'Clicks per day, Nov 15, 2026 to Dec 14, 2026' }),
    ).toBeDefined();
    expect(screen.getByText('Sep 2, 2026 (about 103 days ago)')).toBeDefined();
    expect(screen.queryByRole('button', { name: /edit|delete/i })).toBeNull();
    // One call: the default answer is the baseline and the chosen range.
    expect(calls.filter((c) => c.path.includes('/stats'))).toHaveLength(1);
  });

  it('says "Created" without the age for a link of one day or less', async () => {
    const young = answer();
    open('/', {
      [stats]: json(200, {
        ...young,
        link: { ...young.link, createdAt: '2026-12-14T08:00:00.000Z' },
      }),
    });
    expect(await screen.findByText('Dec 14, 2026')).toBeDefined();
    expect(screen.queryByText(/days ago/)).toBeNull();
  });

  it('highlights the best day in the table, and with a coarser granularity its bucket', async () => {
    const view = open('/', { [stats]: json(200, answer()) });
    await userEvent.click(await screen.findByRole('button', { name: 'Show as table' }));
    const table = screen.getByRole('table', { name: /Clicks per day/ });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(30);
    const best = rows.filter((row) => within(row).queryByText('best day Nov 27, 2026') !== null);
    expect(best).toHaveLength(1);
    expect(within(best[0] as HTMLElement).getAllByRole('cell')[1]?.textContent).toBe('41');
    view.unmount();

    const weeks = answer({
      range: { from: '2026-11-15', to: TODAY, granularity: 'week' },
      series: [
        { date: '2026-11-15', count: 20 },
        { date: '2026-11-16', count: 90 },
        { date: '2026-11-23', count: 100 },
        { date: '2026-11-30', count: 50 },
      ],
    });
    open('/?range=30d&granularity=week', {
      [stats]: json(200, answer()),
      [`${stats}?from=2026-11-15&granularity=week`]: json(200, weeks),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show as table' }));
    const bucket = within(screen.getByRole('table', { name: /Clicks per week/ }))
      .getAllByRole('row')
      .find((row) => within(row).queryByText(/best day/) !== null);
    // 2026-11-27 lies in the week of Nov 23.
    expect(within(bucket as HTMLElement).getAllByRole('cell')[0]?.textContent).toBe(
      'Nov 23, 2026 best day Nov 27, 2026',
    );
  });

  it('changes the range and the granularity in the address and the data', async () => {
    const twelve = answer({
      range: { from: '2026-01-01', to: TODAY, granularity: 'month' },
      series: [{ date: '2026-01-01', count: 7 }],
    });
    const { getByTestId } = open('/', {
      [stats]: json(200, answer()),
      [`${stats}?from=2026-01-01&granularity=month`]: json(200, twelve),
    });
    await userEvent.click(await screen.findByRole('radio', { name: '12 months' }));
    expect(
      await screen.findByRole('img', { name: 'Clicks per month, Jan 1, 2026 to Dec 14, 2026' }),
    ).toBeDefined();
    await waitFor(() => {
      expect(getByTestId('location').textContent).toBe('/?range=12m');
    });
    expect(screen.getByRole('radio', { name: 'Month' })).toHaveProperty('checked', true);
  });

  it('draws the last 24 hours without a granularity control', async () => {
    open('/?range=24h', { [stats]: json(200, answer()) });
    expect(
      await screen.findByRole('img', { name: 'Clicks per hour, last 24 hours' }),
    ).toBeDefined();
    expect(screen.queryByRole('radio', { name: 'Week' })).toBeNull();
  });

  it('shows the server message under From for a custom range over the bounds, and no chart', async () => {
    const message =
      'Choose a later start date or a coarser granularity: at most 366 days, 156 weeks or 120 months';
    const { getByTestId } = open('/', {
      [stats]: json(200, answer()),
      [`${stats}?from=2026-11-15&to=2026-12-14&granularity=day`]: json(200, answer()),
      [`${stats}?from=2020-01-01&to=2026-12-14&granularity=day`]: problem(
        400,
        'validation-failed',
        'Validation failed',
        { errors: [{ field: 'query.from', message }] },
      ),
    });
    await userEvent.click(await screen.findByRole('radio', { name: 'Custom' }));
    const from = await screen.findByLabelText('From');
    await userEvent.clear(from);
    await userEvent.type(from, '2020-01-01');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.getByLabelText('From').getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText(
        'The range was not drawn. Choose a later start date or a coarser granularity.',
      ),
    ).toBeDefined();
    expect(screen.queryByTestId('clicks-chart')).toBeNull();
    expect(getByTestId('location').textContent).toBe(
      '/?from=2020-01-01&to=2026-12-14&granularity=day',
    );
  });

  it('shows the public page link only when public statistics are on', async () => {
    const off = open('/', { [stats]: json(200, answer()) });
    await screen.findByText('1,284');
    expect(screen.queryByRole('link', { name: 'Public statistics page' })).toBeNull();
    off.unmount();
    open('/', { [stats]: json(200, answer()) }, true);
    const anchor = await screen.findByRole('link', { name: 'Public statistics page' });
    expect(anchor.getAttribute('href')).toBe('https://sho.rt/abc+');
  });

  it('opens a tab by its fragment, rewrites an unknown one and leaves the page anchors alone', async () => {
    const first = open('/#stat_tab_sources', { [stats]: json(200, answer()) });
    expect(
      await screen.findByRole('tab', { name: 'Traffic sources', selected: true }),
    ).toBeDefined();
    expect(document.getElementById('stat_tab_sources')).not.toBeNull();
    first.unmount();

    const second = open('/?range=30d#stat_tab_nope', { [stats]: json(200, answer()) });
    expect(
      await screen.findByRole('tab', { name: 'Traffic statistics', selected: true }),
    ).toBeDefined();
    await waitFor(() => {
      expect(second.getByTestId('location').textContent).toBe('/?range=30d');
    });
    expect(second.container.ownerDocument.location.hash).toBeDefined();
    second.unmount();

    const third = open('/#share', { [stats]: json(200, answer()) });
    expect(
      await screen.findByRole('tab', { name: 'Traffic statistics', selected: true }),
    ).toBeDefined();
    expect(third.getByTestId('location').textContent).toBe('/');
  });

  it('moves between the tabs with the arrow keys and writes the fragment', async () => {
    const { getByTestId } = open('/#stat_tab_traffic', { [stats]: json(200, answer()) });
    (await screen.findByRole('tab', { name: 'Traffic statistics' })).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Traffic location', selected: true })).toBeDefined();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Traffic sources', selected: true })).toBeDefined();
    await waitFor(() => {
      expect(getByTestId('location').textContent).toBe('/');
    });
  });

  it('lists referrer hosts with Other and Direct against Referrer, as plain text', async () => {
    open('/#stat_tab_sources', { [stats]: json(200, answer()) });
    const hosts = await screen.findByRole('table', {
      name: 'Referred clicks by host, top 20 and other, Nov 15, 2026 to Dec 14, 2026',
    });
    const text = (table: HTMLElement) =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((c) => c.textContent),
        );
    expect(text(hosts)).toEqual([
      ['news.example.org', '310'],
      ['t.co', '142'],
      ['Other', '88'],
    ]);
    expect(within(hosts).queryByRole('link')).toBeNull();
    expect(text(screen.getByRole('table', { name: /Direct and referred clicks/ }))).toEqual([
      ['Direct', '744'],
      ['Referrer', '540'],
    ]);
  });

  it('shows the direct figure for a link with direct clicks only, and "No referrer data." for none', async () => {
    const direct = answer({
      referrers: { items: [], other: 0, direct: 17, referred: 0 },
    });
    const first = open('/#stat_tab_sources', { [stats]: json(200, direct) });
    const table = await screen.findByRole('table', { name: /Direct and referred clicks/ });
    expect(within(table).getByText('17')).toBeDefined();
    expect(screen.queryByText('No referrer data.')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Referrer hosts' })).toBeNull();
    first.unmount();

    open('/#stat_tab_sources', {
      [stats]: json(200, answer({ referrers: { items: [], other: 0, direct: 0, referred: 0 } })),
    });
    expect(await screen.findByText('No referrer data.')).toBeDefined();
  });

  it('shows the empty texts for a link without clicks', async () => {
    const empty = answer({
      total: 0,
      countries: { items: [], other: 0, unknown: 0 },
      referrers: { items: [], other: 0, direct: 0, referred: 0 },
    });
    empty.summary.bestDay = null;
    open('/', { [stats]: json(200, empty) });
    expect(await screen.findByText('No traffic yet. Get some clicks first!')).toBeDefined();
    await userEvent.click(screen.getByRole('tab', { name: 'Traffic location' }));
    expect(await screen.findByText('No country data.')).toBeDefined();
  });

  it('shows a skeleton while loading, and the error with its request id and Try again', async () => {
    let fail = true;
    open('/', {
      [stats]: () => (fail ? problem(500, 'server-error', 'Server error') : json(200, answer())),
    });
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
    expect(
      await screen.findByText(/The statistics could not be loaded\. Try again later\./),
    ).toBeDefined();
    expect(screen.getByText('req-1')).toBeDefined();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('1,284')).toBeDefined();
  });

  it('names the wait of a 503 with Retry-After', async () => {
    open('/', {
      [stats]: problem(503, 'unavailable', 'Unavailable', { retryAfter: 5 }),
    });
    expect(
      await screen.findByText(/The statistics are busy right now\. Try again in 5 seconds\./),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('says so when the link was deleted meanwhile', async () => {
    open('/', { [stats]: problem(404, 'not-found', 'Not found') });
    expect(await screen.findByText('This link does not exist.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps the figures and the range controls when a range fails, with Try again', async () => {
    let fail = true;
    open('/?range=7d', {
      [stats]: json(200, answer()),
      [`${stats}?from=2026-12-08&granularity=day`]: () =>
        fail ? problem(503, 'unavailable', 'Unavailable', { retryAfter: 5 }) : json(200, answer()),
    });
    expect(await screen.findByText(/busy right now/)).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Traffic sources' })).toBeDefined();
    // The key figures, the summary and the range controls stay; no chart is drawn.
    expect(screen.getByText('Total clicks')).toBeDefined();
    expect(screen.getByRole('radio', { name: '7 days' })).toHaveProperty('checked', true);
    expect(screen.queryByTestId('clicks-chart')).toBeNull();
    // Another range can be chosen from there.
    expect(screen.getByRole('radio', { name: '30 days' })).toBeDefined();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('clicks-chart')).toBeDefined();
  });

  it('keeps the range controls when a range is limited, with its own text', async () => {
    open('/?range=7d', {
      [stats]: json(200, answer()),
      [`${stats}?from=2026-12-08&granularity=day`]: problem(429, 'rate-limited', 'Too many', {
        retryAfter: 30,
      }),
    });
    expect(await screen.findByText(/Too many requests from your address/)).toBeDefined();
    expect(screen.getByRole('radio', { name: '7 days' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('drops a granularity the range does not allow, also after the address changes', async () => {
    const { getByTestId } = open('/?range=24h&granularity=week', {
      [stats]: json(200, answer()),
    });
    await waitFor(() => {
      expect(getByTestId('location').textContent).toBe('/?range=24h');
    });
  });

  it('scrolls the section into view once, on opening with a tab fragment, and not on tab changes', async () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.id);
    });
    try {
      const section = document.createElement('section');
      section.id = 'stats';
      document.body.append(section);
      open('/#stat_tab_sources', { [stats]: json(200, answer()) });
      await screen.findByRole('tab', { name: 'Traffic sources', selected: true });
      await waitFor(() => {
        expect(scrolled).toEqual(['stats']);
      });
      await userEvent.click(screen.getByRole('tab', { name: 'Traffic location' }));
      await screen.findByRole('tab', { name: 'Traffic location', selected: true });
      expect(scrolled).toEqual(['stats']);
      section.remove();
    } finally {
      spy.mockRestore();
    }
  });
});
