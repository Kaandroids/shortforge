import { Text } from '@mantine/core';
import { formatCount } from '../../shared/format.js';
import { t } from '../../shared/strings.js';

/**
 * "Display X to Y of Z URLs", with ", counting N clicks" while a search or a filter is active. The
 * numbers are the server's: the browser only formats them.
 */
export function ListSummary({
  id,
  page,
  pageSize,
  totalItems,
  matchedClicks,
  filtered,
}: {
  id: string;
  page: number;
  pageSize: number;
  totalItems: number;
  matchedClicks: number;
  filtered: boolean;
}) {
  const params = {
    from: formatCount((page - 1) * pageSize + 1),
    to: formatCount(Math.min(page * pageSize, totalItems)),
    total: formatCount(totalItems),
  };
  return (
    <Text id={id} size="sm" c="dimmed" mb="xs">
      {filtered
        ? t('web.links.displayCounting', { ...params, clicks: formatCount(matchedClicks) })
        : t('web.links.display', params)}
    </Text>
  );
}
