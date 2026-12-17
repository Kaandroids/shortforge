import { Alert, Button, CopyButton, Group, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { displayShortUrl } from './display.js';
import { OutboundLink } from './OutboundLink.js';

/**
 * What the create dialog shows after the request: the new short URL, or the existing link of a
 * URL that already had one. Copy puts the short URL on the clipboard; Open details leads to the
 * detail page. Focus moves to Open details, since the form is gone.
 */
export function LinkResult({
  link,
  existing,
  onClose,
  closeTo,
  closeLabel,
}: {
  link: LinkBody;
  existing: boolean;
  /** Called by Close and by Open details; a page that has no dialog to close leaves it out. */
  onClose?: () => void;
  /** The second button leads here instead of closing: the quick-shorten page's "Go to links". */
  closeTo?: string;
  closeLabel?: string;
}) {
  const details = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    details.current?.focus();
  }, []);

  return (
    <>
      <Alert color={existing ? 'blue' : 'green'} role="status" mb="sm">
        <Text fw={700} size="sm">
          {existing ? t('web.links.existing') : t('web.links.linkCreated')}
        </Text>
        <Group gap="xs" my={6} wrap="nowrap">
          <OutboundLink url={link.shortUrl} c="dark.9">
            {displayShortUrl(link.shortUrl)}
          </OutboundLink>
          <CopyButton value={link.shortUrl} timeout={2000}>
            {({ copied, copy }) => (
              <Button variant="default" size="compact-sm" onClick={copy}>
                {copied ? t('web.links.copied') : t('web.links.copy')}
              </Button>
            )}
          </CopyButton>
        </Group>
        {link.title === null ? null : (
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            {link.title}
          </Text>
        )}
        <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {link.url}
        </Text>
      </Alert>
      <Group justify="flex-end">
        {closeTo === undefined ? (
          <Button variant="default" onClick={onClose}>
            {closeLabel ?? t('web.links.close')}
          </Button>
        ) : (
          <Button variant="default" component={Link} to={closeTo}>
            {closeLabel ?? t('web.links.close')}
          </Button>
        )}
        <Button component={Link} to={`/links/${link.id}`} ref={details} onClick={onClose}>
          {t('web.links.openDetails')}
        </Button>
      </Group>
    </>
  );
}
