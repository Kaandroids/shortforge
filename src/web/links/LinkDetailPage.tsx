import {
  Alert,
  Anchor,
  Box,
  Button,
  CopyButton,
  Group,
  Paper,
  Skeleton,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { formatCount } from '../../shared/format.js';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { api, asApiError } from '../api/client.js';
import { queryKeys, useLink } from '../api/queries.js';
import { useFormatDateTime } from '../app/dates.js';
import { notifyError, notifySuccess } from '../app/notify.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { DeleteLinkDialog } from './DeleteLinkDialog.js';
import { asciiHostOf, displayShortUrl } from './display.js';
import { EditLinkDialog } from './EditLinkDialog.js';
import { OutboundLink } from './OutboundLink.js';
import { linkDetailPanels } from './panels.js';
import { ShareBox } from './ShareBox.js';

/** The id of the address, or nothing when it is not a link id (digits, 1 or more). */
function parseId(raw: string | undefined): number | undefined {
  return raw !== undefined && /^[1-9][0-9]{0,14}$/.test(raw) ? Number(raw) : undefined;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Text component="dt" size="sm" c="dimmed">
        {label}
      </Text>
      <Text component="dd" size="sm" m={0} style={{ overflowWrap: 'anywhere' }}>
        {children}
      </Text>
    </>
  );
}

/**
 * The statistics section: the panels that modules registered in `panels.tsx`, in order, or a
 * sentence when there is none.
 */
export function StatisticsSlot({ link }: { link: LinkBody }) {
  const panels = [...linkDetailPanels].sort((a, b) => a.order - b.order);
  return (
    <Paper withBorder p="md" mb="md" id="stats" component="section" aria-labelledby="stats-heading">
      <Title order={2} fz="lg" mb="sm" id="stats-heading">
        {t('web.linkDetail.statsHeading')}
      </Title>
      {panels.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('web.linkDetail.statsEmpty')}
        </Text>
      ) : (
        panels.map((panel) => <div key={panel.id}>{panel.render(link)}</div>)
      )}
    </Paper>
  );
}

/** The link detail page: the facts of one link, the share box and the statistics slot. */
export function LinkDetailPage() {
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  const query = useLink(id);
  const link = query.data;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hash, key, state } = useLocation() as { hash: string; key: string; state: unknown };
  const formatDateTime = useFormatDateTime();
  const listSearch =
    typeof state === 'object' &&
    state !== null &&
    'listSearch' in state &&
    typeof state.listSearch === 'string'
      ? state.listSearch
      : '';
  const backTo = { pathname: '/', search: listSearch };

  const error = query.isError ? asApiError(query.error) : undefined;
  const missing = id === undefined || error?.status === 404;

  usePageTitle(
    missing
      ? t('web.linkDetail.notFound')
      : link !== undefined
        ? displayShortUrl(link.shortUrl)
        : error !== undefined
          ? t('web.linkDetail.loadFailed')
          : t('web.linkDetail.loading'),
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const notFoundHeading = useRef<HTMLHeadingElement>(null);
  const hadLink = useRef(false);

  const [editTarget, setEditTarget] = useState<LinkBody | undefined>();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [gone, setGone] = useState(false);

  const remove = useMutation({
    mutationFn: (target: LinkBody) => api('DELETE', `/links/${target.id}`),
  });

  async function confirmDelete() {
    if (link === undefined) return;
    try {
      await remove.mutateAsync(link);
    } catch (caught) {
      const error = asApiError(caught);
      notifyError(error.title, error.detail);
      setDeleteOpen(false);
      // Already deleted elsewhere: the page now shows "not found".
      if (error.status === 404) setGone(true);
      await queryClient.invalidateQueries({ queryKey: ['link', link.id] });
      return;
    }
    notifySuccess(t('web.links.deleted', { shortUrl: displayShortUrl(link.shortUrl) }));
    setGone(true);
    setDeleteOpen(false);
    queryClient.removeQueries({ queryKey: ['link', link.id] });
    await queryClient.invalidateQueries({ queryKey: queryKeys.links });
    void navigate(backTo);
  }

  // The list's Stats and Share actions arrive with `#stats` or `#share`: scroll there once loaded.
  const loaded = link !== undefined;
  useEffect(() => {
    // The statistics panel's own fragments (`#stat_tab_…`) are the panel's business: it scrolls
    // once on opening, and changing tabs must not move the page.
    if (!loaded || hash === '' || hash.startsWith('#stat_tab_')) return;
    let wanted = hash.slice(1);
    try {
      wanted = decodeURIComponent(wanted);
    } catch {
      // A malformed escape names no section: nothing to scroll to.
      return;
    }
    document.getElementById(wanted)?.scrollIntoView?.();
    // A click on a link to the hash the address already has is a new location with the same hash.
  }, [loaded, hash, key]);

  // A link that turns out to be gone while the page is open: focus goes to the new heading.
  useEffect(() => {
    // After a 404 the query keeps its last data, so `missing` decides, not `link`.
    if (!missing) {
      if (link !== undefined) hadLink.current = true;
    } else if (hadLink.current) {
      hadLink.current = false;
      notFoundHeading.current?.focus();
    }
  }, [link, missing]);

  if (missing) {
    return (
      <>
        <PageHeading headingRef={notFoundHeading}>{t('web.linkDetail.notFound')}</PageHeading>
        <Text c="dimmed" mb="md">
          {t('web.linkDetail.notFoundText')}
        </Text>
        <Button component={Link} to={backTo} variant="default">
          {t('web.linkDetail.back')}
        </Button>
      </>
    );
  }

  if (error !== undefined) {
    return (
      <>
        <PageHeading>{t('web.linkDetail.loadFailed')}</PageHeading>
        <Alert color="red" role="alert" mb="md">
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
            void query.refetch();
          }}
        >
          {t('web.tryAgain')}
        </Button>
      </>
    );
  }

  if (link === undefined) {
    return (
      <div role="status" aria-busy="true">
        <VisuallyHidden>{t('web.linkDetail.loading')}</VisuallyHidden>
        <Skeleton height={32} width="40%" mb="md" />
        <Paper withBorder p="md" mb="md">
          <Skeleton height={14} width="80%" mb={10} />
          <Skeleton height={14} width="60%" mb={10} />
          <Skeleton height={14} width="70%" />
        </Paper>
      </div>
    );
  }

  const ascii = asciiHostOf(link.url);

  return (
    <>
      <Text size="sm" mb="xs">
        <Anchor component={Link} to={backTo}>
          {t('web.linkDetail.back')}
        </Anchor>
      </Text>
      <Group justify="space-between" align="center" mb="md" wrap="wrap">
        <PageHeading headingRef={heading}>{displayShortUrl(link.shortUrl)}</PageHeading>
        <Group gap="xs">
          <Button
            variant="default"
            onClick={() => {
              setEditTarget(link);
              setEditOpen(true);
            }}
          >
            {t('web.linkDetail.edit')}
          </Button>
          <Button
            variant="outline"
            color="red.9"
            onClick={() => {
              setDeleteOpen(true);
            }}
          >
            {t('web.linkDetail.delete')}
          </Button>
        </Group>
      </Group>

      <Paper withBorder p="md" mb="md" component="section" aria-label={t('web.linkDetail.details')}>
        <Box
          component="dl"
          m={0}
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(80px, 130px) 1fr',
            gap: '8px 12px',
          }}
        >
          <Row label={t('web.linkDetail.shortUrl')}>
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
          </Row>
          <Row label={t('web.linkDetail.longUrl')}>
            <OutboundLink url={link.url} />
            {ascii === undefined ? null : (
              <Text size="xs" c="dimmed">
                {t('web.linkDetail.asciiHost', { host: ascii })}
              </Text>
            )}
          </Row>
          <Row label={t('web.linkDetail.title')}>{link.title ?? t('web.linkDetail.noTitle')}</Row>
          <Row label={t('web.linkDetail.created')}>
            {t('web.linkDetail.createdBy', {
              date: formatDateTime(link.createdAt),
              user: link.createdBy?.username ?? t('web.links.deletedUser'),
            })}
          </Row>
          <Row label={t('web.linkDetail.updated')}>{formatDateTime(link.updatedAt)}</Row>
          <Row label={t('web.linkDetail.clicks')}>
            <Group gap="md" component="span">
              {formatCount(link.clickCount)}
              <Anchor component={Link} to="#stats" state={state} replace>
                {t('web.linkDetail.viewStats')}
              </Anchor>
            </Group>
          </Row>
        </Box>
      </Paper>

      <ShareBox key={`${link.id}:${link.updatedAt}`} link={link} />
      <StatisticsSlot link={link} />

      <EditLinkDialog
        link={editTarget}
        opened={editOpen}
        onClose={() => {
          setEditOpen(false);
        }}
        returnFocus
        onNotFound={() => {
          setGone(true);
        }}
        onExited={() => {
          setEditTarget(undefined);
        }}
      />
      <DeleteLinkDialog
        link={link}
        opened={deleteOpen}
        busy={remove.isPending}
        returnFocus={!gone}
        onConfirm={() => {
          void confirmDelete();
        }}
        onClose={() => {
          setDeleteOpen(false);
        }}
        onExited={() => {
          setGone(false);
        }}
      />
    </>
  );
}
