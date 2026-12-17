import { Alert, Button, Group, Pagination, Paper, Select, Text } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { formatCount } from '../../shared/format.js';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { api, asApiError } from '../api/client.js';
import { queryKeys, useLinks } from '../api/queries.js';
import { notifyError, notifySuccess } from '../app/notify.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { CreateLinkDialog } from './CreateLinkDialog.js';
import { DeleteLinkDialog } from './DeleteLinkDialog.js';
import { displayShortUrl } from './display.js';
import { EditLinkDialog } from './EditLinkDialog.js';
import { LinkTable, TableSkeleton } from './LinkTable.js';
import { ListFilters } from './ListFilters.js';
import { ListSummary } from './ListSummary.js';
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  defaultOrder,
  effectiveSort,
  isFiltered,
  parseListState,
  toSearch,
  withChange,
  type ListState,
} from './listState.js';

const SUMMARY_ID = 'links-summary';

/** The link list: the totals, the search and filters, the table and the paging. */
export function LinksPage() {
  usePageTitle(t('web.nav.links'));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { search: addressSearch } = useLocation();
  const state = parseListState(new URLSearchParams(addressSearch));
  const search = toSearch(state);
  const links = useLinks(search);
  const heading = useRef<HTMLHeadingElement>(null);

  // The last link of the confirmation stays until the dialog has faded out.
  const [target, setTarget] = useState<LinkBody | undefined>();
  const [open, setOpen] = useState(false);
  const [rowGone, setRowGone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addGeneration, setAddGeneration] = useState(0);
  const [editGone, setEditGone] = useState(false);
  const [editTarget, setEditTarget] = useState<LinkBody | undefined>();
  const [editOpen, setEditOpen] = useState(false);

  /** Writes the address; every write is a history step, so Back steps through list states. */
  function go(next: ListState, replace = false) {
    const query = toSearch(next);
    void navigate({ pathname: '/', search: query === '' ? '' : `?${query}` }, { replace });
  }

  const remove = useMutation({
    mutationFn: (link: LinkBody) => api('DELETE', `/links/${link.id}`),
  });

  async function confirmDelete() {
    if (target === undefined) return;
    const link = target;
    try {
      await remove.mutateAsync(link);
      notifySuccess(t('web.links.deleted', { shortUrl: displayShortUrl(link.shortUrl) }));
      setRowGone(true);
    } catch (caught) {
      const error = asApiError(caught);
      notifyError(error.title, error.detail);
      // A link that was already deleted elsewhere is gone from the list as well.
      if (error.status === 404) setRowGone(true);
    }
    setOpen(false);
    await queryClient.invalidateQueries({ queryKey: queryKeys.links });
  }

  // After a delete the opener's row is gone: focus goes to the heading once the dialog has closed.
  function dialogClosed() {
    if (rowGone) heading.current?.focus();
    setRowGone(false);
    setTarget(undefined);
  }

  const data = links.data;
  const error = links.isError ? asApiError(links.error) : undefined;
  const fieldErrors = error?.status === 400 ? error.fieldErrors() : {};

  // A page past the last one (after a delete, or a typed address) shows the last page instead.
  useEffect(() => {
    if (
      data !== undefined &&
      !links.isPlaceholderData &&
      data.items.length === 0 &&
      data.totalPages > 0 &&
      data.page > data.totalPages
    ) {
      go({ ...state, page: String(data.totalPages) }, true);
    }
    // `go` and `state` follow the address, which `search` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, links.isPlaceholderData, search]);

  const { sort, order } = effectiveSort(state);
  const filtered = isFiltered(state);
  const pageSize = Number(state.pageSize === '' ? DEFAULT_PAGE_SIZE : state.pageSize);
  const sizeOptions = [
    ...new Set<number>([...PAGE_SIZES, ...(Number.isInteger(pageSize) ? [pageSize] : [])]),
  ]
    .sort((a, b) => a - b)
    .map((size) => ({ value: String(size), label: String(size) }));

  function sortBy(column: string) {
    const next = column === sort ? (order === 'asc' ? 'desc' : 'asc') : defaultOrder(column);
    go(withChange(state, { sort: column, order: next }));
  }

  return (
    <>
      <Group justify="space-between" align="center" mb="xs">
        <PageHeading headingRef={heading}>{t('web.nav.links')}</PageHeading>
        <Button
          onClick={() => {
            setAddGeneration((n) => n + 1);
            setAdding(true);
          }}
        >
          {t('web.links.add')}
        </Button>
      </Group>

      {data === undefined ? null : (
        <Paper withBorder p="md" mb="md" role="region" aria-label={t('web.links.totals')}>
          <Group gap={40}>
            <div>
              <Text fw={700} fz={22} lh={1.2}>
                {formatCount(data.summary.allLinks)}
              </Text>
              <Text size="sm" c="dimmed">
                {t('web.links.totalLinks')}
              </Text>
            </div>
            <div>
              <Text fw={700} fz={22} lh={1.2}>
                {formatCount(data.summary.allClicks)}
              </Text>
              <Text size="sm" c="dimmed">
                {t('web.links.totalClicks')}
              </Text>
            </div>
          </Group>
        </Paper>
      )}

      <Paper withBorder p="md" mb="md">
        <ListFilters
          key={search}
          state={state}
          errors={fieldErrors}
          onApply={(draft) => {
            go({ ...draft, page: '' });
          }}
          onClear={() => {
            void navigate('/');
          }}
        />
      </Paper>

      {links.isPending ? <TableSkeleton /> : null}

      {error === undefined ? null : error.status === 400 ? (
        <Alert color="red" role="alert" mb="md">
          <b>{error.title}</b>
          <br />
          {t('web.links.filterError')}
        </Alert>
      ) : (
        <>
          <Alert color="red" role="alert" mb="md">
            <b>{t('web.links.loadFailed')}</b>
            <br />
            {error.detail}
            {error.requestId === undefined ? null : (
              <>
                {' '}
                {t('web.requestId')} <code>{error.requestId}</code>
              </>
            )}
          </Alert>
          <Button
            variant="default"
            onClick={() => {
              void links.refetch();
            }}
          >
            {t('web.tryAgain')}
          </Button>
        </>
      )}

      {data === undefined || error !== undefined ? null : data.totalItems === 0 ? (
        <Paper withBorder p="lg" ta="center">
          <Text fw={600}>{t('web.links.none')}</Text>
          {state.q === '' ? null : (
            <Text size="sm" c="dimmed">
              {t('web.links.lessSpecific')}
            </Text>
          )}
        </Paper>
      ) : (
        <>
          {data.page > data.totalPages ? null : (
            <ListSummary
              id={SUMMARY_ID}
              page={data.page}
              pageSize={data.pageSize}
              totalItems={data.totalItems}
              matchedClicks={data.summary.matchedClicks}
              filtered={filtered}
            />
          )}
          <LinkTable
            items={data.items}
            sort={sort}
            order={order}
            busy={links.isFetching}
            describedBy={SUMMARY_ID}
            onSort={sortBy}
            onEdit={(link) => {
              setEditGone(false);
              setEditTarget(link);
              setEditOpen(true);
            }}
            onDelete={(link) => {
              setRowGone(false);
              setTarget(link);
              setOpen(true);
            }}
          />
          <Group justify="space-between" mt="sm" align="center">
            <Pagination
              total={data.totalPages}
              value={data.page}
              onChange={(page) => {
                go(withChange(state, { page: String(page) }));
              }}
              withEdges
              aria-label={t('web.links.pages')}
              getControlProps={(control) => ({
                'aria-label': {
                  first: t('web.links.pageFirst'),
                  previous: t('web.links.pagePrevious'),
                  next: t('web.links.pageNext'),
                  last: t('web.links.pageLast'),
                }[control],
              })}
              getItemProps={(page) => ({
                'aria-label': t('web.links.pageNumber', { page }),
                'aria-current': page === data.page ? 'page' : undefined,
              })}
            />
            <Select
              label={t('web.links.rowsPerPage')}
              data={sizeOptions}
              value={String(pageSize)}
              onChange={(value) => {
                if (value !== null) go(withChange(state, { pageSize: value }));
              }}
              allowDeselect={false}
              w={110}
            />
          </Group>
        </>
      )}

      <CreateLinkDialog
        opened={adding}
        generation={addGeneration}
        onClose={() => {
          setAdding(false);
        }}
      />
      <EditLinkDialog
        link={editTarget}
        opened={editOpen}
        onClose={() => {
          setEditOpen(false);
        }}
        returnFocus={!editGone}
        onNotFound={() => {
          setEditGone(true);
        }}
        onExited={() => {
          // The link is gone: the opener's row is too, so focus goes to the heading.
          if (editGone) heading.current?.focus();
          setEditGone(false);
          setEditTarget(undefined);
        }}
      />
      <DeleteLinkDialog
        link={target}
        opened={open}
        busy={remove.isPending}
        returnFocus={!rowGone}
        onConfirm={() => {
          void confirmDelete();
        }}
        onClose={() => {
          setOpen(false);
        }}
        onExited={dialogClosed}
      />
    </>
  );
}
