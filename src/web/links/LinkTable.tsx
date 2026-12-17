import {
  Anchor,
  Button,
  Group,
  Skeleton,
  Table,
  Text,
  Tooltip,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import { Link, useLocation } from 'react-router';
import { formatCount } from '../../shared/format.js';
import type { LinkBody } from '../../shared/links.js';
import { t, type StringKey } from '../../shared/strings.js';
import { useFormatDate } from '../app/dates.js';
import { displayShortUrl } from './display.js';
import { OutboundLink } from './OutboundLink.js';

const COLUMNS = [
  { sort: 'keyword', label: 'web.links.colShort', width: '17%' },
  { sort: 'title', label: 'web.links.colTitle', width: '39%' },
  { sort: 'createdAt', label: 'web.links.colCreated', width: '13%' },
  { sort: 'clicks', label: 'web.links.colClicks', width: '8%' },
] as const satisfies readonly { sort: string; label: StringKey; width: string }[];

const SORT_LABELS: Record<string, StringKey> = {
  createdAt: 'web.links.sort.createdAt',
  keyword: 'web.links.sort.keyword',
  url: 'web.links.sort.url',
  title: 'web.links.sort.title',
  clicks: 'web.links.sort.clicks',
};

/** The caption of the table: the column and the direction of the sort. */
export function captionText(sort: string, order: string): string {
  const column = SORT_LABELS[sort];
  return t('web.links.caption', {
    column: column === undefined ? sort : t(column),
    order: (order === 'asc' ? t('web.links.order.asc') : t('web.links.order.desc')).toLowerCase(),
  });
}

/** The arrow of a sort header: decoration only, the state is in `aria-sort`. */
function sortMark(active: boolean, order: string): string {
  if (!active) return '\u21C5';
  return order === 'asc' ? '\u25B2' : '\u25BC';
}

function ariaSort(active: boolean, order: string): 'ascending' | 'descending' | 'none' {
  if (!active) return 'none';
  return order === 'asc' ? 'ascending' : 'descending';
}

/** Placeholder rows while the first answer loads. */
export function TableSkeleton() {
  return (
    <Table aria-busy="true" aria-label={t('web.loading')}>
      <Table.Tbody>
        {[0, 1, 2].map((row) => (
          <Table.Tr key={row}>
            {[0, 1, 2, 3].map((cell) => (
              <Table.Td key={cell}>
                <Skeleton height={14} width="70%" />
              </Table.Td>
            ))}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/**
 * The table of links as the server returned them. The headers of the sortable columns are buttons;
 * Delete asks the page to open its confirmation. Rows and actions are keyed by the link id.
 */
export function LinkTable({
  items,
  sort,
  order,
  busy,
  describedBy,
  onSort,
  onEdit,
  onDelete,
}: {
  items: readonly LinkBody[];
  sort: string;
  order: string;
  busy: boolean;
  describedBy: string;
  onSort: (column: string) => void;
  onEdit: (link: LinkBody) => void;
  onDelete: (link: LinkBody) => void;
}) {
  const formatDate = useFormatDate();
  // The detail page leads back to the list as it was left.
  const from = { listSearch: useLocation().search };
  return (
    <Table.ScrollContainer minWidth={760}>
      <Table
        layout="fixed"
        verticalSpacing="xs"
        withTableBorder
        aria-busy={busy}
        aria-describedby={describedBy}
      >
        <Table.Caption>
          <VisuallyHidden>{captionText(sort, order)}</VisuallyHidden>
        </Table.Caption>
        <colgroup>
          {COLUMNS.map((column) => (
            <col key={column.sort} style={{ width: column.width }} />
          ))}
          <col style={{ width: '23%' }} />
        </colgroup>
        <Table.Thead>
          <Table.Tr>
            {COLUMNS.map((column) => (
              <Table.Th
                key={column.sort}
                scope="col"
                aria-sort={ariaSort(sort === column.sort, order)}
              >
                <UnstyledButton
                  fw={700}
                  fz="sm"
                  onClick={() => {
                    onSort(column.sort);
                  }}
                >
                  {t(column.label)}{' '}
                  <span aria-hidden="true">{sortMark(sort === column.sort, order)}</span>
                </UnstyledButton>
              </Table.Th>
            ))}
            <Table.Th scope="col">
              <VisuallyHidden>{t('web.links.colActions')}</VisuallyHidden>
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((link) => {
            const heading = link.title ?? link.url;
            return (
              <Table.Tr key={link.id}>
                <Table.Td>
                  <Anchor
                    component={Link}
                    to={`/links/${link.id}`}
                    state={from}
                    truncate="end"
                    display="block"
                  >
                    {displayShortUrl(link.shortUrl)}
                  </Anchor>
                </Table.Td>
                <Table.Td>
                  <Tooltip
                    label={heading}
                    multiline
                    maw={420}
                    openDelay={300}
                    events={{ hover: true, focus: true, touch: false }}
                  >
                    <Text size="sm" truncate="end" tabIndex={0}>
                      {heading}
                    </Text>
                  </Tooltip>
                  <Tooltip
                    label={link.url}
                    multiline
                    maw={420}
                    openDelay={300}
                    events={{ hover: true, focus: true, touch: false }}
                  >
                    <div>
                      <OutboundLink url={link.url} c="dimmed" size="xs" truncate />
                    </div>
                  </Tooltip>
                </Table.Td>
                <Table.Td>{formatDate(link.createdAt)}</Table.Td>
                <Table.Td>{formatCount(link.clickCount)}</Table.Td>
                <Table.Td>
                  <Group gap={6} wrap="nowrap">
                    <Button
                      component={Link}
                      to={`/links/${link.id}#stats`}
                      state={from}
                      variant="default"
                      size="compact-sm"
                      aria-label={t('web.links.statsFor', { keyword: link.keyword })}
                    >
                      {t('web.links.stats')}
                    </Button>
                    <Button
                      component={Link}
                      to={`/links/${link.id}#share`}
                      state={from}
                      variant="default"
                      size="compact-sm"
                      aria-label={t('web.links.shareFor', { keyword: link.keyword })}
                    >
                      {t('web.links.share')}
                    </Button>
                    <Button
                      variant="default"
                      size="compact-sm"
                      aria-label={t('web.links.editFor', { keyword: link.keyword })}
                      onClick={() => {
                        onEdit(link);
                      }}
                    >
                      {t('web.links.edit')}
                    </Button>
                    <Button
                      variant="outline"
                      color="red"
                      size="compact-sm"
                      aria-label={t('web.links.deleteFor', { keyword: link.keyword })}
                      onClick={() => {
                        onDelete(link);
                      }}
                    >
                      {t('web.links.delete')}
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
