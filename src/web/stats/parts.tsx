import { Group, Paper, Skeleton, Text } from '@mantine/core';

/** What the lazy charts show while their chunk loads. */
export function ChartFallback() {
  return <Skeleton height={220} mb="sm" />;
}

/** One key figure: a large value and its caption. */
export function Kpi({ value, label }: { value: string; label: string }) {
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

/** One line of a summary list: a label and its value. */
export function SummaryRow({ label, value }: { label: string; value: string }) {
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
