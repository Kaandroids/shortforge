import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../shared/days.js';
import type { PublicLinkStats } from '../../shared/stats.js';
import { json, mockApi, problem, renderWithProviders, site } from '../test/render.js';
import { PublicStatsPage } from './PublicStatsPage.js';

// The chart code is a lazy chunk: load it once, before the tests, so that none of them pays for it.
configure({ asyncUtilTimeout: 5000 });
beforeAll(async () => {
  await Promise.all([import('./charts/ClicksChart.js'), import('./charts/BreakdownChart.js')]);
}, 60_000);

const TODAY = '2026-12-14';

type Overrides = Partial<PublicLinkStats> & {
  hits?: { h24?: number; d7?: number; d30?: number; all?: number };
};

/** The answer for 30 days by day ending TODAY, with `count` clicks on every day by default. */
function answer(overrides: Overrides = {}): PublicLinkStats {
  const { hits, ...rest } = overrides;
  const series = Array.from({ length: 30 }, (_, i) => ({
    date: addDays(TODAY, i - 29),
    count: i === 29 ? 5 : 0,
  }));
  const figure = (n = 0) => ({ hits: n, average: n / 7 });
  return {
    link: {
      keyword: 'abc',
      shortUrl: 'https://sho.rt/abc',
      url: 'https://example.com/reports/2026/q3',
      title: 'Quarterly report',
      createdAt: '2026-09-02T10:00:00.000Z',
    },
    timezone: 'Europe/Berlin',
    range: { from: addDays(TODAY, -29), to: TODAY, granularity: 'day' },
    total: 8,
    series,
    last24Hours: Array.from({ length: 24 }, (_, i) => ({
      hour: `2026-12-${i < 12 ? '13' : '14'}T${String((i + 12) % 24).padStart(2, '0')}:00:00.000Z`,
      count: i === 23 ? 8 : 0,
    })),
    summary: {
      ranges: {
        '24h': figure(hits?.h24 ?? 8),
        '7d': figure(hits?.d7 ?? 8),
        '30d': figure(hits?.d30 ?? 8),
        all: figure(hits?.all ?? 8),
      },
      createdAt: '2026-09-02T10:00:00.000Z',
      bestDay: { date: '2026-12-14', count: 5 },
    },
    countries: {
      items: [{ code: 'DE', name: 'Germany', count: 5 }],
      other: 0,
      unknown: 3,
    },
    breakdownFrom: { date: '2026-11-15', retentionDays: 180 },
    ...rest,
  };
}

function ok(body: PublicLinkStats) {
  return json(200, body);
}

function Probe() {
  return null;
}

function open(route: string, routes: Record<string, ReturnType<typeof ok> | (() => Response)>) {
  const all = mockApi({ 'GET /site': json(200, site), ...routes });
  // The statistics calls only: the site name is read too.
  const calls = {
    get length() {
      return all.filter((c) => c.path.startsWith('/public/stats')).length;
    },
    map: <T,>(f: (c: (typeof all)[number]) => T) =>
      all.filter((c) => c.path.startsWith('/public/stats')).map(f),
    every: (f: (c: (typeof all)[number]) => boolean) =>
      all.filter((c) => c.path.startsWith('/public/stats')).every(f),
    some: (f: (c: (typeof all)[number]) => boolean) => all.some(f),
  };
  const view = renderWithProviders(
    <>
      <PublicStatsPage keyword="abc" />
      <Probe />
    </>,
    route,
  );
  return { calls, ...view };
}

const base = 'GET /public/stats/abc';

describe('PublicStatsPage', () => {
  it('shows the header, the totals and, by auto-selection, the last 24 hours', async () => {
    const { calls, getByTestId } = open('/abc+', { [base]: ok(answer()) });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Quarterly report' }),
    ).toBeDefined();
    expect(screen.getByText('sho.rt/abc')).toBeDefined();
    const link = screen.getByRole('link', { name: 'https://example.com/reports/2026/q3' });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(
      screen.getByText(/Created Sep 2, 2026 \(about 103 days ago\) · Times in Europe\/Berlin/),
    ).toBeDefined();
    expect(screen.getByText('Total clicks')).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Last 24 hours' })).toHaveProperty('checked', true);
    expect(
      await screen.findByRole('img', { name: 'Clicks per hour, last 24 hours' }),
    ).toBeDefined();
    // The 30-day answer decided it: no second figures call.
    expect(calls.map((c) => c.path)).toEqual(['/public/stats/abc']);
    // The choice is written into the address, with the first tab.
    await waitFor(() => {
      expect(getByTestId('location').textContent).toContain('?range=24h');
    });
    await waitFor(() => {
      expect(document.title).toBe('Statistics of sho.rt/abc · My links');
    });
  });

  it('shortens a URL of over 500 characters in the header and keeps its whole address in the link', async () => {
    const long = `https://example.com/${'a'.repeat(520)}`;
    const whole = answer();
    open('/abc+', {
      [base]: ok({ ...whole, link: { ...whole.link, url: long } }),
    });
    await screen.findByRole('heading', { level: 1, name: 'Quarterly report' });
    const link = screen.getByRole('link', { name: long });
    expect(link.getAttribute('href')).toBe(long);
    expect(link.getAttribute('data-truncate')).toBe('end');
    expect(link.style.display).toBe('block');
  });

  it('opens on 7 days when only that has clicks, with one more call', async () => {
    const week = answer({
      range: { from: addDays(TODAY, -6), to: TODAY, granularity: 'day' },
      series: Array.from({ length: 7 }, (_, i) => ({ date: addDays(TODAY, i - 6), count: i })),
    });
    const { calls } = open('/abc+', {
      [base]: ok(answer({ hits: { h24: 0, d7: 6, d30: 6, all: 8 } })),
      [`${base}?from=2026-12-08&granularity=day`]: ok(week),
    });
    expect(
      await screen.findByRole('img', { name: 'Clicks per day, Dec 8, 2026 to Dec 14, 2026' }),
    ).toBeDefined();
    expect(screen.getByRole('radio', { name: '7 days' })).toHaveProperty('checked', true);
    expect(calls.map((c) => c.path)).toHaveLength(2);
  });

  it('uses at most three calls when only all time has clicks', async () => {
    const twelve = answer({
      range: { from: '2026-01-01', to: TODAY, granularity: 'month' },
      series: [{ date: '2026-01-01', count: 0 }],
    });
    const all = answer({
      range: { from: '2026-09-02', to: TODAY, granularity: 'day' },
      hits: { h24: 0, d7: 0, d30: 0, all: 8 },
    });
    const { calls } = open('/abc+', {
      [base]: ok(answer({ hits: { h24: 0, d7: 0, d30: 0, all: 8 } })),
      [`${base}?from=2026-01-01&granularity=month`]: ok(twelve),
      [`${base}?from=2026-09-02&granularity=day`]: ok(all),
    });
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'All time' })).toHaveProperty('checked', true);
    });
    expect(calls).toHaveLength(3);
  });

  it('keeps a range named in the address and sends the preset without an end date', async () => {
    const { calls } = open('/abc+?range=7d&granularity=week#stat_tab_traffic', {
      [base]: ok(answer()),
      [`${base}?from=2026-12-08&granularity=week`]: ok(
        answer({
          range: { from: '2026-12-08', to: TODAY, granularity: 'week' },
          series: [
            { date: '2026-12-08', count: 2 },
            { date: '2026-12-14', count: 5 },
          ],
        }),
      ),
    });
    expect(
      await screen.findByRole('img', { name: 'Clicks per week, Dec 8, 2026 to Dec 14, 2026' }),
    ).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveProperty('checked', true);
    expect(calls.every((c) => !c.path.includes('to='))).toBe(true);
  });

  it('shows 30 rows with the same numbers behind "Show as table", 29 of them 0 for a young link', async () => {
    open('/abc+?range=30d', { [base]: ok(answer()) });
    const toggle = await screen.findByRole('button', { name: 'Show as table' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide table' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    const table = screen.getByRole('table', {
      name: 'Clicks per day, Nov 15, 2026 to Dec 14, 2026',
    });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(30);
    expect(
      rows.filter((row) => within(row).getAllByRole('cell')[1]?.textContent === '0'),
    ).toHaveLength(29);
    expect(within(rows[29] as HTMLElement).getAllByRole('cell')[1]?.textContent).toBe('5');
  });

  it('shows the empty texts for a link without clicks', async () => {
    const empty = answer({
      total: 0,
      hits: { h24: 0, d7: 0, d30: 0, all: 0 },
      countries: { items: [], other: 0, unknown: 0 },
    });
    empty.summary.bestDay = null;
    empty.series = empty.series.map((point) => ({ ...point, count: 0 }));
    open('/abc+', { [base]: ok(empty) });
    expect(await screen.findByText('No traffic yet. Get some clicks first!')).toBeDefined();
    await userEvent.click(screen.getByRole('tab', { name: 'Traffic location' }));
    expect(await screen.findByText('No country data.')).toBeDefined();
  });

  it('opens a tab by its fragment, and rewrites an unknown fragment to the first tab', async () => {
    const view = open('/abc+?range=30d#stat_tab_locations', { [base]: ok(answer()) });
    expect(
      await screen.findByRole('tab', { name: 'Traffic location', selected: true }),
    ).toBeDefined();
    expect(
      document.getElementById('stat_tab_locations')?.closest('[role="tabpanel"]'),
    ).not.toBeNull();
    view.unmount();

    const second = open('/abc+?range=30d#nope', { [base]: ok(answer()) });
    expect(
      await screen.findByRole('tab', { name: 'Traffic statistics', selected: true }),
    ).toBeDefined();
    await waitFor(() => {
      expect(second.getByTestId('location').textContent).toContain('/abc+?range=30d');
    });
  });

  it('moves between the tabs with the arrow keys', async () => {
    open('/abc+?range=30d#stat_tab_traffic', { [base]: ok(answer()) });
    const first = await screen.findByRole('tab', { name: 'Traffic statistics' });
    first.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Traffic location', selected: true })).toBeDefined();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Share', selected: true })).toBeDefined();
    expect(screen.queryByRole('tab', { name: /sources/i })).toBeNull();
  });

  it('lists the countries with flag, code, name and clicks, Other and Unknown last, and leaves Unknown out of the chart', async () => {
    const data = answer({
      countries: {
        items: [
          { code: 'DE', name: 'Germany', count: 5 },
          { code: 'XK', name: 'Kosovo', count: 2 },
        ],
        other: 4,
        unknown: 3,
      },
    });
    open('/abc+?range=30d#stat_tab_locations', { [base]: ok(data) });
    const chart = await screen.findByRole('img', {
      name: 'Clicks by country, top 20 and other, Nov 15, 2026 to Dec 14, 2026',
    });
    expect(chart).toBeDefined();
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['🇩🇪', 'DE', 'Germany', '5'],
      ['🇽🇰', 'XK', 'Kosovo', '2'],
      ['', '', 'Other', '4'],
      ['', '', 'Unknown (not in the chart)', '3'],
    ]);
    // The legend names the drawn slices only.
    const legend = chart.parentElement?.querySelector('ul');
    expect(legend?.textContent).toBe('GermanyKosovoOther');
    expect(
      screen.getByText(
        'Country and source details cover Nov 15, 2026 to Dec 14, 2026. Older clicks keep only their daily counts (kept for 180 days).',
      ),
    ).toBeDefined();
  });

  it('says that details are kept forever when retention is off', async () => {
    open('/abc+?range=30d#stat_tab_locations', {
      [base]: ok(answer({ breakdownFrom: { date: '2026-11-15', retentionDays: 0 } })),
    });
    expect(
      await screen.findByText('Country and source details cover Nov 15, 2026 to Dec 14, 2026.'),
    ).toBeDefined();
  });

  it('shows the share tab with plain links, the statistics address and the counter', async () => {
    open('/abc+?range=30d#stat_tab_share', { [base]: ok(answer()) });
    expect(await screen.findByDisplayValue('https://sho.rt/abc')).toBeDefined();
    expect(screen.getByText('https://sho.rt/abc+')).toBeDefined();
    expect(screen.getByText('35 / 280')).toBeDefined();
    for (const name of ['Share with Twitter', 'Share with Facebook']) {
      const anchor = screen.getByRole('link', { name });
      expect(anchor.tagName).toBe('A');
      expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    }
    // No form control edits the link.
    expect(screen.queryByRole('button', { name: /edit|delete/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDefined();
  });

  it('renders a stored address that is not http or https as text, and a title as text', async () => {
    const data = answer({
      link: {
        keyword: 'abc',
        shortUrl: 'https://sho.rt/abc',
        url: 'javascript:alert(1)',
        title: '<script>alert(1)</script>',
        createdAt: '2026-09-02T10:00:00.000Z',
      },
    });
    open('/abc+?range=30d', { [base]: ok(data) });
    expect(
      await screen.findByRole('heading', { level: 1, name: '<script>alert(1)</script>' }),
    ).toBeDefined();
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull();
    expect(document.querySelector('script:not([src])')).toBeNull();
  });

  it('shows the long URL as the heading when the link has no title', async () => {
    const data = answer();
    data.link.title = null;
    open('/abc+?range=30d', { [base]: ok(data) });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'https://example.com/reports/2026/q3' }),
    ).toBeDefined();
  });

  it('shows the punycode host next to a Unicode host', async () => {
    const data = answer();
    data.link.url = 'https://bücher.example/neu';
    open('/abc+?range=30d', { [base]: ok(data) });
    expect(await screen.findByText('Shown in browsers as xn--bcher-kva.example')).toBeDefined();
  });

  it('carries the geolocation attribution as a static line with two plain links', async () => {
    const calls = open('/abc+?range=30d', { [base]: ok(answer()) }).calls;
    const credit = await screen.findByRole('link', { name: 'IP geolocation by DB-IP' });
    expect(credit.getAttribute('href')).toBe('https://db-ip.com');
    expect(credit.getAttribute('rel')).toBe('noopener noreferrer');
    const licence = screen.getByRole('link', { name: 'CC BY 4.0' });
    expect(licence.getAttribute('href')).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(calls.some((c) => c.path.includes('/about'))).toBe(false);
  });

  it('changes the range by the controls and writes it into the address', async () => {
    const view = open('/abc+?range=30d', {
      [base]: ok(answer()),
      [`${base}?from=2026-12-08&granularity=day`]: ok(
        answer({
          range: { from: '2026-12-08', to: TODAY, granularity: 'day' },
          series: [{ date: '2026-12-14', count: 5 }],
        }),
      ),
    });
    await userEvent.click(await screen.findByRole('radio', { name: '7 days' }));
    await waitFor(() => {
      expect(view.getByTestId('location').textContent).toContain('?range=7d');
    });
    expect(
      await screen.findByRole('img', { name: 'Clicks per day, Dec 8, 2026 to Dec 14, 2026' }),
    ).toBeDefined();
  });

  it('disables the granularities that would exceed their bound and hides them for 24 hours', async () => {
    const old = answer();
    old.link.createdAt = '2020-01-01T10:00:00.000Z';
    open('/abc+?range=all', {
      [base]: ok(old),
      [`${base}?from=2020-01-01&granularity=month`]: ok(
        answer({ range: { from: '2020-01-01', to: TODAY, granularity: 'month' } }),
      ),
    });
    expect(await screen.findByRole('radio', { name: 'Month' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: 'Day' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveProperty('disabled', true);
  });

  it('hides the granularity for the last 24 hours', async () => {
    open('/abc+?range=24h', { [base]: ok(answer()) });
    await screen.findByRole('radio', { name: 'Last 24 hours' });
    expect(screen.queryByRole('radio', { name: 'Day' })).toBeNull();
  });

  it('shows a failure with the request id and tries again', async () => {
    let calls = 0;
    open('/abc+', {
      [base]: () => {
        calls += 1;
        return calls === 1 ? problem(500, 'server-error', 'Server error') : ok(answer());
      },
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The statistics could not be loaded. Try again later.');
    expect(alert.textContent).toContain('req-1');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Quarterly report' }),
    ).toBeDefined();
  });

  it('says so on a 429, without a retry button', async () => {
    open('/abc+', { [base]: problem(429, 'rate-limited', 'Too many requests') });
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Too many requests from your address. Try again in a minute.',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows a busy loading state until the first answer', async () => {
    open('/abc+', { [base]: ok(answer()) });
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
    await screen.findByRole('heading', { level: 1 });
  });

  it('shows the failure and Try again on the Locations tab too, not a loader', async () => {
    let calls = 0;
    open('/abc+?range=7d#stat_tab_locations', {
      [base]: ok(answer()),
      [`${base}?from=2026-12-08&granularity=day`]: () => {
        calls += 1;
        return calls === 1 ? problem(500, 'server-error', 'Server error') : ok(answer());
      },
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The statistics could not be loaded. Try again later.');
    expect(screen.queryByRole('status')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeDefined();
  });

  it('shows the 429 text on the Locations tab', async () => {
    open('/abc+?range=7d#stat_tab_locations', {
      [base]: ok(answer()),
      [`${base}?from=2026-12-08&granularity=day`]: problem(429, 'rate-limited', 'Too many'),
    });
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Too many requests from your address. Try again in a minute.',
    );
  });

  it('drops a granularity the preset does not allow from the address', async () => {
    const old = answer();
    old.link.createdAt = '2020-01-01T10:00:00.000Z';
    const view = open('/abc+?range=all&granularity=day', {
      [base]: ok(old),
      [`${base}?from=2020-01-01&granularity=month`]: ok(
        answer({ range: { from: '2020-01-01', to: TODAY, granularity: 'month' } }),
      ),
    });
    await waitFor(() => {
      expect(view.getByTestId('location').textContent).toBe('/abc+?range=all');
    });
  });
});
