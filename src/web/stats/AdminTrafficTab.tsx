import {
  Alert,
  Box,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { Suspense, useState } from 'react';
import { addDays } from '../../shared/days.js';
import { formatCount } from '../../shared/format.js';
import type { Granularity, LinkStats } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import type { ApiError } from '../api/client.js';
import { ClicksChart } from './charts/lazy.js';
import { trafficView } from './figures.js';
import { dayLabel, formatAverage, hourLabel, wholeDaysBetween } from './format.js';
import { ChartFallback, Kpi, SummaryRow } from './parts.js';
import { StatsFailure } from './StatsFailure.js';
import { allowedGranularities, presetRange, PRESETS, resolveRange, type Preset } from './ranges.js';
import type { AdminView } from './statsState.js';

const RANGE_LABELS: Record<Preset | 'custom', () => string> = {
  '24h': () => t('web.stats.range24h'),
  '7d': () => t('web.stats.range7d'),
  '30d': () => t('web.stats.range30d'),
  '12m': () => t('web.stats.range12m'),
  all: () => t('web.stats.rangeAll'),
  custom: () => t('web.stats.rangeCustom'),
};

const GRANULARITY_LABELS: Record<Granularity, () => string> = {
  day: () => t('web.stats.granularityDay'),
  week: () => t('web.stats.granularityWeek'),
  month: () => t('web.stats.granularityMonth'),
};

const GRANULARITY_ORDER: Granularity[] = ['day', 'week', 'month'];

/** The two date fields of a custom range; the server's message for a date sits under its field. */
function CustomRange({
  view,
  error,
  onApply,
}: {
  view: Extract<AdminView, { kind: 'custom' }>;
  error: ApiError | undefined;
  onApply: (from: string, to: string) => void;
}) {
  const [from, setFrom] = useState(view.from);
  const [to, setTo] = useState(view.to);
  const messages = error?.status === 400 ? error.fieldErrors() : {};
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onApply(from, to);
      }}
    >
      <Group align="flex-start" gap="sm" mb="sm">
        <TextInput
          type="date"
          label={t('web.stats.customFrom')}
          value={from}
          error={messages['from']}
          onChange={(event) => {
            setFrom(event.currentTarget.value);
          }}
        />
        <TextInput
          type="date"
          label={t('web.stats.customTo')}
          value={to}
          error={messages['to']}
          onChange={(event) => {
            setTo(event.currentTarget.value);
          }}
        />
        <Button type="submit" mt={25}>
          {t('web.stats.customApply')}
        </Button>
      </Group>
    </form>
  );
}

/**
 * The Traffic statistics tab of the admin panel: the key figures, the range and granularity
 * controls (with a custom range), the chart with the best day highlighted in its table, and the
 * summary. `base` is the answer for 30 days, which the key figures and the summary are read from;
 * `data` is the answer for the chosen range, `undefined` while it loads or when it was refused.
 */
export function AdminTrafficTab({
  base,
  data,
  view,
  today,
  createdDay,
  busy,
  error,
  onRetry,
  onView,
}: {
  base: LinkStats;
  data: LinkStats | undefined;
  view: AdminView;
  today: string;
  createdDay: string;
  busy: boolean;
  /** Why `data` is missing, when the server refused the range or failed. */
  error: ApiError | undefined;
  onRetry: () => void;
  onView: (view: AdminView) => void;
}) {
  const { summary } = base;
  const week = summary.ranges['7d'];
  const custom = view.kind === 'custom';
  const preset: Preset = view.kind === 'preset' ? view.preset : '30d';
  const hours = view.kind === 'preset' && view.preset === '24h';
  const resolved = resolveRange(preset, view.granularity, today, createdDay);
  const granularity = custom ? view.granularity : resolved.granularity;
  const presetBase = presetRange(preset, today, createdDay);
  const allowed = custom
    ? GRANULARITY_ORDER
    : presetBase === undefined
      ? []
      : allowedGranularities(presetBase.from, today);

  const shown = data === undefined ? undefined : trafficView(data, hours, true);
  const first = data?.last24Hours[0];
  const last = data?.last24Hours[data.last24Hours.length - 1];
  const created = createdDay;
  const age = wholeDaysBetween(created, today);

  return (
    <Stack gap="md">
      <Group gap="sm" align="stretch">
        <Kpi value={formatCount(base.total)} label={t('web.stats.kpiTotal')} />
        <Kpi
          value={formatCount(week.hits)}
          label={t('web.stats.kpiWeek', { average: formatAverage(week.average) })}
        />
        <Kpi
          value={summary.bestDay === null ? '–' : dayLabel(summary.bestDay.date)}
          label={t('web.stats.kpiBest', { count: formatCount(summary.bestDay?.count ?? 0) })}
        />
        <Kpi value={formatAverage(summary.ranges.all.average)} label={t('web.stats.kpiPerDay')} />
      </Group>

      {base.total === 0 ? (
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
                value={custom ? 'custom' : preset}
                onChange={(value) => {
                  if (value === 'custom') {
                    onView({
                      kind: 'custom',
                      from: addDays(today, -29),
                      to: today,
                      granularity: 'day',
                    });
                  } else {
                    const next = PRESETS.find((candidate) => candidate === value);
                    if (next !== undefined) {
                      onView({ kind: 'preset', preset: next, granularity: undefined });
                    }
                  }
                }}
                data={[...PRESETS, 'custom' as const].map((value) => ({
                  value,
                  label: RANGE_LABELS[value](),
                }))}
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
                  value={granularity}
                  onChange={(value) => {
                    const next = GRANULARITY_ORDER.find((candidate) => candidate === value);
                    if (next === undefined) return;
                    onView(
                      view.kind === 'custom'
                        ? { ...view, granularity: next }
                        : { kind: 'preset', preset, granularity: next },
                    );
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

          {view.kind === 'custom' ? (
            <CustomRange
              key={`${view.from}|${view.to}`}
              view={view}
              error={error}
              onApply={(from, to) => {
                onView({ ...view, from, to });
              }}
            />
          ) : null}

          {error === undefined ? null : error.status === 400 ? (
            <Alert color="red" role="alert">
              {t('web.stats.rangeNotDrawn')}
            </Alert>
          ) : (
            <StatsFailure error={error} onRetry={onRetry} />
          )}

          {shown === undefined ? null : (
            <div aria-busy={busy}>
              <Suspense fallback={<ChartFallback />}>
                <ClicksChart
                  points={shown.points}
                  name={shown.name}
                  columnLabel={shown.columnLabel}
                />
              </Suspense>
            </div>
          )}
          {hours && data !== undefined && first !== undefined && last !== undefined ? (
            <Text size="xs" c="dimmed">
              {t('web.stats.hoursNote', {
                from: hourLabel(first.hour, data.timezone),
                to: hourLabel(last.hour, data.timezone),
                zone: data.timezone,
              })}
            </Text>
          ) : null}
          {resolved.capped && preset === 'all' && !custom ? (
            <Text size="xs" c="dimmed">
              {t('web.stats.cappedNote')}
            </Text>
          ) : null}
        </>
      )}

      <section aria-labelledby="summary-heading">
        <Title order={3} fz="md" mb="xs" id="summary-heading">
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
            label={t('web.stats.createdLabel')}
            value={
              age > 1
                ? t('web.stats.createdAgo', { date: dayLabel(created), days: formatCount(age) })
                : dayLabel(created)
            }
          />
        </Box>
      </section>
    </Stack>
  );
}
