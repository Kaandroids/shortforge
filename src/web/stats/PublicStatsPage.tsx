import {
  Alert,
  Box,
  Button,
  Container,
  CopyButton,
  Group,
  Loader,
  Paper,
  SegmentedControl,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip,
  VisuallyHidden,
  Anchor,
} from '@mantine/core';
import { lazy, Suspense, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { dayOf } from '../../shared/days.js';
import { countryName, flagEmoji } from '../../shared/countries.js';
import { formatCount } from '../../shared/format.js';
import type { Granularity, PublicLinkStats } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { asApiError } from '../api/client.js';
import { usePublicStats, useSiteName } from '../api/queries.js';
import { asciiHostOf, displayShortUrl } from '../links/display.js';
import { OutboundLink } from '../links/OutboundLink.js';
import { ShareBox } from '../links/ShareBox.js';
import { bucketLabel, dayLabel, formatAverage, hourLabel, wholeDaysBetween } from './format.js';
import {
  allowedGranularities,
  autoPreset,
  autoPresetAfter12m,
  presetRange,
  resolveRange,
  type Preset,
} from './ranges.js';
import {
  fragmentOfTab,
  formatStatsSearch,
  panelIdOfTab,
  parseStatsSearch,
  tabOfFragment,
} from './statsState.js';

// The chart code is one chunk, loaded when the first chart is drawn.
const ClicksChart = lazy(() => import('./charts/ClicksChart.js'));
const BreakdownChart = lazy(() => import('./charts/BreakdownChart.js'));

const TABS = ['traffic', 'locations', 'share'] as const;
type TabId = (typeof TABS)[number];
const TAB_LABELS: Record<TabId, () => string> = {
  traffic: () => t('web.stats.tabTraffic'),
  locations: () => t('web.stats.tabLocations'),
  share: () => t('web.stats.tabShare'),
};

const RANGE_LABELS: Record<Preset, () => string> = {
  '24h': () => t('web.stats.range24h'),
  '7d': () => t('web.stats.range7d'),
  '30d': () => t('web.stats.range30d'),
  '12m': () => t('web.stats.range12m'),
  all: () => t('web.stats.rangeAll'),
};

const GRANULARITY_LABELS: Record<Granularity, () => string> = {
  day: () => t('web.stats.granularityDay'),
  week: () => t('web.stats.granularityWeek'),
  month: () => t('web.stats.granularityMonth'),
};

const PRESET_ORDER: Preset[] = ['24h', '7d', '30d', '12m', 'all'];
const GRANULARITY_ORDER: Granularity[] = ['day', 'week', 'month'];

function ChartFallback() {
  return <Skeleton height={220} mb="sm" />;
}

function Kpi({ value, label }: { value: string; label: string }) {
  return (
    <Paper withBorder p="sm" style={{ flex: '1 1 160px' }}>
      <Text fz={24} fw={700} lh={1.2}>
        {value}
      </Text>
      <Text size="sm" c="dimmed">
        {label}
      </Text>
    </Paper>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <Group
      component="li"
      justify="space-between"
      py={6}
      style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
    >
      <span>{label}</span>
      <span>{value}</span>
    </Group>
  );
}

/** The Traffic tab: key figures, range controls, the chart and the summary. */
function TrafficPanel({
  data,
  today,
  createdDay,
  preset,
  granularity,
  busy,
  onRange,
  onGranularity,
}: {
  data: PublicLinkStats;
  today: string;
  createdDay: string;
  preset: Preset;
  granularity: Granularity;
  busy: boolean;
  onRange: (preset: Preset) => void;
  onGranularity: (granularity: Granularity) => void;
}) {
  const { summary } = data;
  const week = summary.ranges['7d'];
  const resolved = resolveRange(preset, granularity, today, createdDay);
  const base = presetRange(preset, today, createdDay);
  const allowed = base === undefined ? [] : allowedGranularities(base.from, today);

  const hours = preset === '24h';
  const points = hours
    ? data.last24Hours.map((hour) => ({
        label: hourLabel(hour.hour, data.timezone),
        count: hour.count,
      }))
    : data.series.map((point) => ({
        label: bucketLabel(point.date, data.range.granularity),
        count: point.count,
      }));
  const first = data.last24Hours[0];
  const last = data.last24Hours[data.last24Hours.length - 1];
  const chartName = hours
    ? t('web.stats.chartHour')
    : t(
        data.range.granularity === 'month'
          ? 'web.stats.chartMonth'
          : data.range.granularity === 'week'
            ? 'web.stats.chartWeek'
            : 'web.stats.chartDay',
        { from: dayLabel(data.range.from), to: dayLabel(data.range.to) },
      );
  const columnLabel = hours
    ? t('web.stats.colHour')
    : data.range.granularity === 'month'
      ? t('web.stats.colMonth')
      : data.range.granularity === 'week'
        ? t('web.stats.colWeek')
        : t('web.stats.colDay');

  return (
    <Stack gap="md">
      <Group gap="sm" align="stretch">
        <Kpi value={formatCount(data.total)} label={t('web.stats.kpiTotal')} />
        <Kpi
          value={formatCount(week.hits)}
          label={t('web.stats.kpiWeek', { average: formatAverage(week.average) })}
        />
        <Kpi
          value={summary.bestDay === null ? '–' : dayLabel(summary.bestDay.date)}
          label={t('web.stats.kpiBest', { count: formatCount(summary.bestDay?.count ?? 0) })}
        />
      </Group>

      {data.total === 0 ? (
        <Text c="dimmed">{t('web.stats.noTraffic')}</Text>
      ) : (
        <>
          <Group gap="md" align="center">
            <Group gap="xs" align="center">
              <Text size="sm" c="dimmed" id="range-label">
                {t('web.stats.rangeLabel')}
              </Text>
              <SegmentedControl
                size="xs"
                aria-labelledby="range-label"
                value={preset}
                onChange={(value) => {
                  onRange(value);
                }}
                data={PRESET_ORDER.map((value) => ({ value, label: RANGE_LABELS[value]() }))}
              />
            </Group>
            {hours ? null : (
              <Group gap="xs" align="center">
                <Text size="sm" c="dimmed" id="granularity-label">
                  {t('web.stats.granularityLabel')}
                </Text>
                <SegmentedControl
                  size="xs"
                  aria-labelledby="granularity-label"
                  value={resolved.granularity}
                  onChange={(value) => {
                    onGranularity(value);
                  }}
                  data={GRANULARITY_ORDER.map((value) => ({
                    value,
                    label: GRANULARITY_LABELS[value](),
                    disabled: !allowed.includes(value),
                  }))}
                />
              </Group>
            )}
          </Group>

          <div aria-busy={busy}>
            <Suspense fallback={<ChartFallback />}>
              <ClicksChart points={points} name={chartName} columnLabel={columnLabel} />
            </Suspense>
          </div>
          {hours && first !== undefined && last !== undefined ? (
            <Text size="xs" c="dimmed">
              {t('web.stats.hoursNote', {
                from: hourLabel(first.hour, data.timezone),
                to: hourLabel(last.hour, data.timezone),
                zone: data.timezone,
              })}
            </Text>
          ) : null}
          {resolved.capped && preset === 'all' ? (
            <Text size="xs" c="dimmed">
              {t('web.stats.cappedNote')}
            </Text>
          ) : null}
        </>
      )}

      <section aria-labelledby="summary-heading">
        <Title order={2} fz="md" mb="xs" id="summary-heading">
          {t('web.stats.summaryHeading')}
        </Title>
        <Box component="ul" fz="sm" m={0} p={0} style={{ listStyle: 'none' }}>
          <SummaryRow
            label={t('web.stats.range24h')}
            value={t('web.stats.summaryHour', {
              count: formatCount(summary.ranges['24h'].hits),
              average: formatAverage(summary.ranges['24h'].average),
            })}
          />
          <SummaryRow
            label={t('web.stats.range7d')}
            value={t('web.stats.summaryDay', {
              count: formatCount(week.hits),
              average: formatAverage(week.average),
            })}
          />
          <SummaryRow
            label={t('web.stats.range30d')}
            value={t('web.stats.summaryDay', {
              count: formatCount(summary.ranges['30d'].hits),
              average: formatAverage(summary.ranges['30d'].average),
            })}
          />
          <SummaryRow
            label={t('web.stats.rangeAll')}
            value={t('web.stats.summaryDay', {
              count: formatCount(summary.ranges.all.hits),
              average: formatAverage(summary.ranges.all.average),
            })}
          />
          <SummaryRow
            label={t('web.stats.bestDay')}
            value={
              summary.bestDay === null
                ? '–'
                : t('web.stats.summaryBest', {
                    date: dayLabel(summary.bestDay.date),
                    count: formatCount(summary.bestDay.count),
                  })
            }
          />
        </Box>
      </section>
    </Stack>
  );
}

/** The Locations tab: the donut of the top 20 and the rest, and the full list. */
function LocationsPanel({ data }: { data: PublicLinkStats }) {
  const { countries, breakdownFrom } = data;
  if (countries.items.length === 0 && countries.other === 0 && countries.unknown === 0) {
    return <Text c="dimmed">{t('web.stats.noCountries')}</Text>;
  }
  const from = dayLabel(breakdownFrom.date);
  const to = dayLabel(data.range.to);
  const rows = [
    ...countries.items.map((item) => ({
      key: item.code,
      cells: [
        <span key="flag" aria-hidden="true">
          {flagEmoji(item.code)}
        </span>,
        item.code,
        countryName(item.code),
        formatCount(item.count),
      ],
    })),
    ...(countries.other > 0
      ? [
          {
            key: 'other',
            cells: ['', '', t('web.stats.other'), formatCount(countries.other)],
          },
        ]
      : []),
    ...(countries.unknown > 0
      ? [
          {
            key: 'unknown',
            cells: [
              '',
              '',
              <span key="unknown">
                {t('web.stats.unknown')}{' '}
                <Text component="span" size="xs" c="dimmed">
                  {t('web.stats.unknownNote')}
                </Text>
              </span>,
              formatCount(countries.unknown),
            ],
          },
        ]
      : []),
  ];
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {breakdownFrom.retentionDays === 0
          ? t('web.stats.breakdownFromForever', { from, to })
          : t('web.stats.breakdownFrom', {
              from,
              to,
              days: formatCount(breakdownFrom.retentionDays),
            })}
      </Text>
      <Suspense fallback={<ChartFallback />}>
        <BreakdownChart
          slices={countries.items.map((item) => ({
            name: countryName(item.code),
            count: item.count,
          }))}
          other={countries.other}
          otherLabel={t('web.stats.other')}
          name={t('web.stats.chartCountries', { from, to })}
          columns={[
            { label: t('web.stats.colFlag'), hidden: true },
            { label: t('web.stats.colCode') },
            { label: t('web.stats.colCountry') },
            { label: t('web.stats.colClicks'), numeric: true },
          ]}
          rows={rows}
        />
      </Suspense>
    </Stack>
  );
}

/** The Share tab: the addresses and the share box of the link list's detail page. */
function SharePanel({ data }: { data: PublicLinkStats }) {
  const { link } = data;
  const ascii = asciiHostOf(link.url);
  const statsUrl = `${link.shortUrl}+`;
  return (
    <Stack gap="md">
      <Box
        component="dl"
        m={0}
        style={{ display: 'grid', gridTemplateColumns: 'minmax(80px, 130px) 1fr', gap: '8px 12px' }}
      >
        <Text component="dt" size="sm" c="dimmed">
          {t('web.linkDetail.shortUrl')}
        </Text>
        <Text component="dd" size="sm" m={0}>
          <Group gap="xs" wrap="nowrap">
            <TextInput
              readOnly
              value={link.shortUrl}
              aria-label={t('web.linkDetail.shortUrl')}
              w={320}
              maw="100%"
            />
            <CopyButton value={link.shortUrl} timeout={2000}>
              {({ copied, copy }) => (
                <Button variant="default" size="compact-md" onClick={copy}>
                  {copied ? t('web.links.copied') : t('web.links.copy')}
                </Button>
              )}
            </CopyButton>
          </Group>
        </Text>
        <Text component="dt" size="sm" c="dimmed">
          {t('web.linkDetail.longUrl')}
        </Text>
        <Text component="dd" size="sm" m={0} style={{ overflowWrap: 'anywhere' }}>
          <OutboundLink url={link.url} />
          {ascii === undefined ? null : (
            <Text size="xs" c="dimmed">
              {t('web.linkDetail.asciiHost', { host: ascii })}
            </Text>
          )}
        </Text>
        <Text component="dt" size="sm" c="dimmed">
          {t('web.stats.statsUrl')}
        </Text>
        <Text component="dd" size="sm" m={0} style={{ overflowWrap: 'anywhere' }}>
          {statsUrl}
        </Text>
      </Box>
      <ShareBox link={link} />
    </Stack>
  );
}

/** The header: title, short URL, long URL and when the link was made. */
function Header({ data, today }: { data: PublicLinkStats; today: string }) {
  const { link } = data;
  const ascii = asciiHostOf(link.url);
  const created = dayOf(new Date(link.createdAt), data.timezone);
  const age = wholeDaysBetween(created, today);
  return (
    <Paper withBorder p="md" mb="md" component="header">
      <Title order={1} fz={28} style={{ overflowWrap: 'anywhere' }}>
        {link.title ?? link.url}
      </Title>
      <Group gap={6} wrap="nowrap" mt={4} mb={2}>
        <Text size="sm" component="span" style={{ flex: 'none' }}>
          {displayShortUrl(link.shortUrl)}
        </Text>
        <Text size="sm" component="span" aria-hidden="true" style={{ flex: 'none' }}>
          {t('web.stats.arrow')}
        </Text>
        <Tooltip label={link.url} multiline maw={420}>
          <Box style={{ minWidth: 0, flex: '1 1 auto' }}>
            <OutboundLink url={link.url} size="sm" truncate />
          </Box>
        </Tooltip>
      </Group>
      {ascii === undefined ? null : (
        <Text size="xs" c="dimmed">
          {t('web.linkDetail.asciiHost', { host: ascii })}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        {age > 1
          ? t('web.stats.created', {
              date: dayLabel(created),
              days: formatCount(age),
              zone: data.timezone,
            })
          : t('web.stats.createdRecently', { date: dayLabel(created), zone: data.timezone })}
      </Text>
    </Paper>
  );
}

function Footer() {
  return (
    <Group component="footer" justify="center" gap="xs" mt="xl" pt="md" fz="xs" c="dimmed">
      <Anchor href="https://db-ip.com" target="_blank" rel="noopener noreferrer" inherit>
        {t('web.stats.geoAttribution')}
      </Anchor>
      <Anchor
        href="https://creativecommons.org/licenses/by/4.0/"
        target="_blank"
        rel="noopener noreferrer"
        inherit
      >
        {t('web.stats.geoLicence')}
      </Anchor>
    </Group>
  );
}

function Failure({
  error,
  onRetry,
}: {
  error: ReturnType<typeof asApiError>;
  onRetry: () => void;
}) {
  return (
    <Stack gap="sm" align="flex-start">
      <Alert color="red" role="alert" w="100%">
        {error.status === 429 ? t('web.stats.tooMany') : t('web.stats.loadFailed')}
        {error.requestId === undefined ? null : (
          <>
            {' '}
            {t('web.requestId')} <code>{error.requestId}</code>
          </>
        )}
      </Alert>
      {error.status === 429 ? null : (
        <Button variant="default" onClick={onRetry}>
          {t('web.tryAgain')}
        </Button>
      )}
    </Stack>
  );
}

/**
 * The public statistics page of one link, reading `GET /api/v1/public/stats/:keyword`. The range
 * and granularity are in the query string and the tab in the fragment, so the address reproduces
 * the view. Without a range in the address the page opens on the shortest one that has clicks.
 */
export function PublicStatsPage({ keyword }: { keyword: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = parseStatsSearch(location.search);
  const { tab, known } = tabOfFragment(location.hash, TABS);

  const baseline = usePublicStats(keyword, '');
  const base = baseline.data;
  const today = base?.range.to;
  const zone = base?.timezone;
  const createdDay =
    base === undefined || zone === undefined
      ? undefined
      : dayOf(new Date(base.link.createdAt), zone);

  // Without a range in the address: 24 hours, 7 or 30 days from the 30-day answer; otherwise the
  // 12-month answer decides between 12 months and all time.
  const auto = base === undefined ? undefined : autoPreset(base.summary);
  const needs12 =
    params.range === undefined &&
    auto === 'check-12m' &&
    today !== undefined &&
    createdDay !== undefined;
  const twelve = usePublicStats(
    keyword,
    today !== undefined && createdDay !== undefined
      ? resolveRange('12m', undefined, today, createdDay).search
      : '12m',
    { enabled: needs12, keepPrevious: false },
  );
  let chosen: Preset | undefined = params.range;
  if (chosen === undefined && auto !== undefined) {
    if (auto !== 'check-12m') chosen = auto;
    else if (twelve.data !== undefined) {
      chosen = autoPresetAfter12m(twelve.data.series.reduce((sum, point) => sum + point.count, 0));
    } else if (twelve.isError) chosen = 'all';
  }
  const resolved =
    chosen !== undefined && today !== undefined && createdDay !== undefined
      ? resolveRange(chosen, params.granularity, today, createdDay)
      : undefined;
  const figures = usePublicStats(keyword, resolved?.search ?? '', {
    enabled: resolved !== undefined,
  });
  const data = resolved === undefined ? undefined : figures.data;

  // The address always names the range and the tab: a choice made by the page is written into it.
  useEffect(() => {
    const rangeMissing = params.range === undefined && chosen !== undefined;
    // A granularity the preset does not allow is dropped from the address.
    const granularityRefused =
      resolved !== undefined &&
      params.granularity !== undefined &&
      resolved.granularity !== params.granularity;
    if (rangeMissing || granularityRefused || !known) {
      void navigate(
        {
          search:
            rangeMissing || granularityRefused
              ? formatStatsSearch({ range: chosen, granularity: undefined })
              : location.search,
          hash: known ? location.hash : fragmentOfTab(TABS[0]),
        },
        { replace: true },
      );
    }
  }, [
    params.range,
    params.granularity,
    resolved,
    chosen,
    known,
    location.search,
    location.hash,
    navigate,
  ]);

  const siteName = useSiteName();
  const shown = data ?? base;
  useEffect(() => {
    document.title =
      shown === undefined
        ? t('web.stats.publicPage')
        : t('web.stats.documentTitle', {
            shortUrl: displayShortUrl(shown.link.shortUrl),
            site: siteName,
          });
  }, [shown, siteName]);

  let content;
  if (baseline.isError && base === undefined) {
    content = (
      <Failure
        error={asApiError(baseline.error)}
        onRetry={() => {
          void baseline.refetch();
        }}
      />
    );
  } else if (base === undefined || today === undefined || createdDay === undefined) {
    content = (
      <div role="status" aria-busy="true">
        <VisuallyHidden>{t('web.loading')}</VisuallyHidden>
        <Skeleton height={32} width="50%" mb="md" />
        <Skeleton height={14} width="80%" mb={10} />
        <Skeleton height={140} />
      </div>
    );
  } else {
    const failed =
      figures.isError && resolved !== undefined ? asApiError(figures.error) : undefined;
    const failure =
      failed === undefined ? undefined : (
        <Failure
          error={failed}
          onRetry={() => {
            void figures.refetch();
          }}
        />
      );
    const loading = (
      <div role="status" aria-busy="true">
        <VisuallyHidden>{t('web.loading')}</VisuallyHidden>
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      </div>
    );
    content = (
      <>
        <Header data={base} today={today} />
        <Tabs
          value={tab}
          onChange={(value) => {
            if (value !== null) {
              void navigate(
                { search: location.search, hash: fragmentOfTab(value) },
                { replace: true },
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
              {failure ??
                (data === undefined || resolved === undefined ? (
                  loading
                ) : (
                  <TrafficPanel
                    data={data}
                    today={today}
                    createdDay={createdDay}
                    preset={resolved.preset}
                    granularity={resolved.granularity}
                    busy={figures.isPlaceholderData}
                    onRange={(preset) => {
                      void navigate(
                        {
                          search: formatStatsSearch({ range: preset, granularity: undefined }),
                          hash: location.hash,
                        },
                        { replace: true },
                      );
                    }}
                    onGranularity={(granularity) => {
                      void navigate(
                        {
                          search: formatStatsSearch({ range: resolved.preset, granularity }),
                          hash: location.hash,
                        },
                        { replace: true },
                      );
                    }}
                  />
                ))}
            </div>
          </Tabs.Panel>
          <Tabs.Panel value="locations">
            <div id={panelIdOfTab('locations')}>
              {failure ?? (data === undefined ? loading : <LocationsPanel data={data} />)}
            </div>
          </Tabs.Panel>
          <Tabs.Panel value="share">
            <div id={panelIdOfTab('share')}>
              <SharePanel data={base} />
            </div>
          </Tabs.Panel>
        </Tabs>
      </>
    );
  }

  return (
    <Container size="md" py="xl" component="main" id="content">
      {content}
      <Footer />
    </Container>
  );
}
