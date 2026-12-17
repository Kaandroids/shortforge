import { Alert, Anchor, Group, Skeleton, Tabs, Text, VisuallyHidden } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { dayOf } from '../../shared/days.js';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { asApiError } from '../api/client.js';
import { useLinkStats, useSite } from '../api/queries.js';
import { AdminTrafficTab } from './AdminTrafficTab.js';
import { LocationsPanel } from './LocationsTab.js';
import { resolveRange } from './ranges.js';
import { SourcesTab } from './SourcesTab.js';
import { StatsFailure } from './StatsFailure.js';
import {
  customQuery,
  formatAdminSearch,
  fragmentOfTab,
  isTabFragment,
  panelIdOfTab,
  parseAdminSearch,
  tabOfFragment,
  type AdminView,
} from './statsState.js';

const TABS = ['traffic', 'locations', 'sources'] as const;
type TabId = (typeof TABS)[number];
const TAB_LABELS: Record<TabId, () => string> = {
  traffic: () => t('web.stats.tabTraffic'),
  locations: () => t('web.stats.tabLocations'),
  sources: () => t('web.stats.tabSources'),
};

function Loading() {
  return (
    <div role="status" aria-busy="true">
      <VisuallyHidden>{t('web.loading')}</VisuallyHidden>
      <Group gap="sm" mb="sm" grow>
        <Skeleton height={64} />
        <Skeleton height={64} />
        <Skeleton height={64} />
      </Group>
      <Skeleton height={140} />
    </div>
  );
}

/**
 * The statistics of one link in the detail page: Traffic, Locations and Sources tabs over
 * `GET /api/v1/links/:id/stats`. The range and granularity are in the query string, the tab in a
 * `#stat_tab_…` fragment; the panel opens on 30 days by day. Nothing here edits the link.
 */
export function LinkStatsPanel({ link }: { link: LinkBody }) {
  const location = useLocation();
  const navigate = useNavigate();
  const view = parseAdminSearch(location.search);
  const { tab, known } = tabOfFragment(location.hash, TABS);
  // The detail page's own state (the list's search) travels with every replacement.
  const state: unknown = location.state;

  const site = useSite().data;
  const baseline = useLinkStats(link.id, '');
  // A placeholder answer can be another link's (the page opened a different id): never shown.
  const base = baseline.data?.link.id === link.id ? baseline.data : undefined;
  const today = base?.range.to;
  const zone = base?.timezone;
  const createdDay =
    base === undefined || zone === undefined
      ? undefined
      : dayOf(new Date(base.link.createdAt), zone);

  const search =
    view.kind === 'custom'
      ? customQuery(view)
      : today === undefined || createdDay === undefined
        ? ''
        : resolveRange(view.preset, view.granularity, today, createdDay).search;
  const figures = useLinkStats(link.id, search, { enabled: base !== undefined });
  // A refused or failed range draws nothing, whatever answer came before it.
  const data =
    figures.isError || figures.data?.link.id !== link.id || base === undefined
      ? undefined
      : figures.data;
  const figuresError = figures.isError ? asApiError(figures.error) : undefined;

  // An unknown `#stat_tab_…` opens the first tab and is rewritten; the page's own anchors
  // (`#stats`, `#share`) are not the tabs' business.
  useEffect(() => {
    if (isTabFragment(location.hash) && !known) {
      void navigate(
        { search: location.search, hash: fragmentOfTab(TABS[0]) },
        { replace: true, state },
      );
    }
  }, [known, location.hash, location.search, state, navigate]);

  // A granularity the preset does not allow is dropped from the address.
  const refused =
    view.kind === 'preset' &&
    view.granularity !== undefined &&
    today !== undefined &&
    createdDay !== undefined &&
    resolveRange(view.preset, view.granularity, today, createdDay).granularity !== view.granularity;
  useEffect(() => {
    const current = parseAdminSearch(location.search);
    if (refused && current.kind === 'preset') {
      void navigate(
        {
          search: formatAdminSearch({ ...current, granularity: undefined }),
          hash: location.hash,
        },
        { replace: true, state },
      );
    }
  }, [refused, location.search, location.hash, state, navigate]);

  // Opening the panel with a tab fragment in the address scrolls the section into view once, when
  // the first answer is there and the page has its final height. Changing tabs later never does.
  const opened = useRef(false);
  const arrived = base !== undefined;
  useEffect(() => {
    if (!arrived || opened.current) return;
    opened.current = true;
    if (isTabFragment(location.hash)) document.getElementById('stats')?.scrollIntoView?.();
  }, [arrived, location.hash]);

  function go(next: AdminView) {
    void navigate(
      { search: formatAdminSearch(next), hash: location.hash },
      { replace: true, state },
    );
  }

  const baselineError =
    baseline.isError && base === undefined ? asApiError(baseline.error) : undefined;
  const zoneShown = site?.siteTimezone ?? zone;

  let content;
  if (baselineError !== undefined) {
    content = (
      <StatsFailure
        error={baselineError}
        onRetry={() => {
          void baseline.refetch();
        }}
      />
    );
  } else if (base === undefined || today === undefined || createdDay === undefined) {
    content = <Loading />;
  } else {
    // A failure of the range that is not a refusal replaces the tabs' figures, as on the public page.
    const loadFailure =
      figuresError !== undefined && figuresError.status !== 400 ? (
        <StatsFailure
          error={figuresError}
          onRetry={() => {
            void figures.refetch();
          }}
        />
      ) : undefined;
    const waiting = data === undefined && figuresError === undefined;
    const refusal = (
      <Alert color="red" role="alert">
        {t('web.stats.rangeNotDrawn')}
      </Alert>
    );
    const idle = figuresError === undefined ? <Loading /> : refusal;
    content = (
      <Tabs
        value={tab}
        onChange={(value) => {
          if (value !== null) {
            void navigate(
              { search: location.search, hash: fragmentOfTab(value) },
              { replace: true, state },
            );
          }
        }}
        keepMounted={false}
      >
        <Tabs.List aria-label={t('web.stats.tabsLabel')} mb="md">
          {TABS.map((id) => (
            <Tabs.Tab key={id} value={id}>
              {TAB_LABELS[id]()}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Tabs.Panel value="traffic">
          <div id={panelIdOfTab('traffic')}>
            {waiting ? (
              <Loading />
            ) : (
              <AdminTrafficTab
                base={base}
                data={data}
                view={view}
                today={today}
                createdDay={createdDay}
                busy={figures.isPlaceholderData}
                error={figuresError}
                onRetry={() => {
                  void figures.refetch();
                }}
                onView={go}
              />
            )}
          </div>
        </Tabs.Panel>
        <Tabs.Panel value="locations">
          <div id={panelIdOfTab('locations')}>
            {loadFailure ?? (data === undefined ? idle : <LocationsPanel data={data} />)}
          </div>
        </Tabs.Panel>
        <Tabs.Panel value="sources">
          <div id={panelIdOfTab('sources')}>
            {loadFailure ?? (data === undefined ? idle : <SourcesTab data={data} />)}
          </div>
        </Tabs.Panel>
      </Tabs>
    );
  }

  return (
    <div>
      <Group gap="xs" mb="sm">
        {zoneShown === undefined ? null : (
          <Text component="span" c="dimmed" size="sm">
            {t('web.stats.timesIn', { zone: zoneShown })}
          </Text>
        )}
        {site?.publicStats === true ? (
          <Anchor href={`${link.shortUrl}+`} size="sm">
            {t('web.stats.publicPage')}
          </Anchor>
        ) : null}
      </Group>
      {content}
    </div>
  );
}
