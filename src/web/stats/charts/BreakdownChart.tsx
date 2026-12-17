import '@mantine/charts/styles.css';
import { DonutChart } from '@mantine/charts';
import { Box, Group, Text } from '@mantine/core';
import { formatCount } from '../../../shared/format.js';
import { FigureTable, type FigureColumn, type FigureRow } from './FigureTable.js';

export interface Slice {
  name: string;
  count: number;
}

/** Slice colours; every slice is also named in the table, so colour never carries meaning alone. */
const COLOURS = [
  'blue.8',
  'green.8',
  'orange.8',
  'grape.8',
  'cyan.8',
  'yellow.8',
  'pink.8',
  'teal.8',
  'indigo.8',
  'lime.8',
  'red.8',
  'violet.8',
];
const OTHER_COLOUR = 'gray.6';

/**
 * A breakdown as a donut in a named box, with its table always shown beside the numbers. `slices`
 * are the named parts and `other` the rest; the table has `rows`, which may hold more than the
 * chart (the clicks of an unknown country are listed, not drawn).
 */
export default function BreakdownChart({
  slices,
  other,
  otherLabel,
  name,
  columns,
  rows,
}: {
  slices: Slice[];
  other: number;
  otherLabel: string;
  name: string;
  columns: FigureColumn[];
  rows: FigureRow[];
}) {
  const data = [
    ...slices.map((slice, index) => ({
      name: slice.name,
      value: slice.count,
      color: COLOURS[index % COLOURS.length] ?? 'blue.8',
    })),
    ...(other > 0 ? [{ name: otherLabel, value: other, color: OTHER_COLOUR }] : []),
  ];
  return (
    <div>
      <Group align="center" gap="lg" mb="md" wrap="wrap">
        <Box role="img" aria-label={name} data-testid="breakdown-chart">
          <DonutChart
            data={data}
            size={180}
            thickness={28}
            withTooltip
            tooltipDataSource="segment"
            valueFormatter={(value) => formatCount(value)}
          />
        </Box>
        <Box component="ul" aria-hidden="true" fz="sm" m={0} p={0} style={{ listStyle: 'none' }}>
          {data.map((slice) => (
            <Group component="li" key={slice.name} gap={6} wrap="nowrap">
              <Box
                component="span"
                w={10}
                h={10}
                style={{
                  borderRadius: 2,
                  display: 'inline-block',
                  background: `var(--mantine-color-${slice.color.replace('.', '-')})`,
                }}
              />
              <Text component="span" size="sm">
                {slice.name}
              </Text>
            </Group>
          ))}
        </Box>
      </Group>
      <FigureTable caption={name} columns={columns} rows={rows} />
    </div>
  );
}
