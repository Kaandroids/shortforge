import '@mantine/charts/styles.css';
import { LineChart } from '@mantine/charts';
import { Badge, Box, Button } from '@mantine/core';
import { useId, useState } from 'react';
import { formatCount } from '../../../shared/format.js';
import { t } from '../../../shared/strings.js';
import { FigureTable } from './FigureTable.js';

export interface ClickPoint {
  /** The bucket as people read it: a day, a month or an hour. Unique within the chart. */
  label: string;
  count: number;
  /** The row is set in bold (the bucket that holds the best day). */
  best?: boolean;
  /** A badge after the label in the table, such as "best day Oct 14". */
  badge?: string;
}

/**
 * Clicks over time: a line chart in a box named for assistive technology, and the same numbers as
 * a table behind "Show as table". The drawing is for the eye; the table is the text alternative.
 */
export default function ClicksChart({
  points,
  name,
  columnLabel,
}: {
  points: ClickPoint[];
  /** What the chart shows and its range, for example "Clicks per day, Nov 15, 2026 to Dec 14, 2026". */
  name: string;
  /** The heading of the first table column: Day, Month or Hour. */
  columnLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const tableId = useId();
  return (
    <div>
      <Box role="img" aria-label={name} data-testid="clicks-chart">
        <LineChart
          h={220}
          data={points}
          dataKey="label"
          series={[{ name: 'count', label: t('web.stats.colClicks'), color: 'blue.8' }]}
          curveType="linear"
          withDots={points.length <= 60}
          yAxisProps={{ allowDecimals: false, domain: [0, 'auto'] }}
          xAxisProps={{ interval: 'preserveStartEnd', minTickGap: 24 }}
          lineChartProps={{ accessibilityLayer: false }}
          valueFormatter={(value) => formatCount(value)}
        />
      </Box>
      <Button
        variant="default"
        size="compact-sm"
        aria-expanded={open}
        aria-controls={tableId}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        {open ? t('web.stats.hideTable') : t('web.stats.showTable')}
      </Button>
      {open ? (
        <FigureTable
          id={tableId}
          caption={name}
          columns={[{ label: columnLabel }, { label: t('web.stats.colClicks'), numeric: true }]}
          rows={points.map((point) => ({
            key: point.label,
            cells: [
              point.badge === undefined ? (
                point.label
              ) : (
                <span key="label">
                  {point.label}{' '}
                  <Badge size="sm" variant="light" component="span">
                    {point.badge}
                  </Badge>
                </span>
              ),
              formatCount(point.count),
            ],
            strong: point.best === true,
          }))}
        />
      ) : null}
    </div>
  );
}
