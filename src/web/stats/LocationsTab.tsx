import { Stack, Text } from '@mantine/core';
import { Suspense } from 'react';
import { countryName, flagEmoji } from '../../shared/countries.js';
import { formatCount } from '../../shared/format.js';
import type { PublicLinkStats } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { BreakdownChart } from './charts/lazy.js';
import { dayLabel } from './format.js';
import { ChartFallback } from './parts.js';

/** The Locations tab: the donut of the top 20 and the rest, and the full list. */
export function LocationsPanel({ data }: { data: PublicLinkStats }) {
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
