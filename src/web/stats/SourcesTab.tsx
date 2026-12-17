import { Stack, Text, Title } from '@mantine/core';
import { Suspense } from 'react';
import { formatCount } from '../../shared/format.js';
import type { LinkStats } from '../../shared/stats.js';
import { t } from '../../shared/strings.js';
import { BreakdownChart } from './charts/lazy.js';
import { dayLabel } from './format.js';
import { ChartFallback } from './parts.js';

/**
 * The Traffic sources tab: the referrer hosts (top 20 and the rest) and direct against referred
 * clicks, each as a donut with its table. Hosts are plain text. "No referrer data." shows only when
 * the window holds no click at all: a link with direct clicks only still shows its direct figure.
 */
export function SourcesTab({ data }: { data: LinkStats }) {
  const { referrers, breakdownFrom } = data;
  if (referrers.direct + referrers.referred === 0) {
    return <Text c="dimmed">{t('web.stats.noReferrers')}</Text>;
  }
  const from = dayLabel(breakdownFrom.date);
  const to = dayLabel(data.range.to);
  const hostRows = [
    ...referrers.items.map((item) => ({
      key: `host:${item.host}`,
      cells: [item.host, formatCount(item.count)],
    })),
    ...(referrers.other > 0
      ? [{ key: 'other', cells: [t('web.stats.other'), formatCount(referrers.other)] }]
      : []),
  ];
  const kinds = [
    { name: t('web.stats.direct'), count: referrers.direct },
    { name: t('web.stats.referrer'), count: referrers.referred },
  ];
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {breakdownFrom.retentionDays === 0
          ? t('web.stats.breakdownFromForever', { from, to })
          : t('web.stats.breakdownFrom', {
              from,
              to,
              days: formatCount(breakdownFrom.retentionDays),
            })}
      </Text>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 16,
        }}
      >
        {hostRows.length === 0 ? null : (
          <section aria-labelledby="hosts-heading">
            <Title order={3} fz="md" mb="xs" id="hosts-heading">
              {t('web.stats.referrerHosts')}
            </Title>
            <Suspense fallback={<ChartFallback />}>
              <BreakdownChart
                slices={referrers.items.map((item) => ({ name: item.host, count: item.count }))}
                other={referrers.other}
                otherLabel={t('web.stats.other')}
                name={t('web.stats.chartReferrers', { from, to })}
                columns={[
                  { label: t('web.stats.colHost') },
                  { label: t('web.stats.colClicks'), numeric: true },
                ]}
                rows={hostRows}
              />
            </Suspense>
          </section>
        )}
        <section aria-labelledby="kinds-heading">
          <Title order={3} fz="md" mb="xs" id="kinds-heading">
            {t('web.stats.directVsReferrer')}
          </Title>
          <Suspense fallback={<ChartFallback />}>
            <BreakdownChart
              slices={kinds.filter((kind) => kind.count > 0)}
              other={0}
              otherLabel={t('web.stats.other')}
              name={t('web.stats.chartDirect', { from, to })}
              columns={[
                { label: t('web.stats.colType') },
                { label: t('web.stats.colClicks'), numeric: true },
              ]}
              rows={kinds.map((kind) => ({
                key: kind.name,
                cells: [kind.name, formatCount(kind.count)],
              }))}
            />
          </Suspense>
        </section>
      </div>
    </Stack>
  );
}
