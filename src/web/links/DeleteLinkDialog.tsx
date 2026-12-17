import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useCallback } from 'react';
import type { LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { displayShortUrl } from './display.js';

/**
 * The confirmation of a deletion: the short URL, the title and the long URL of the link, then
 * Delete and Cancel. Escape cancels. Focus returns to the button that opened it, unless
 * `returnFocus` is false because the row of that button is gone.
 */
export function DeleteLinkDialog({
  link,
  opened,
  busy,
  returnFocus,
  onConfirm,
  onClose,
  onExited,
}: {
  link: LinkBody | undefined;
  opened: boolean;
  busy: boolean;
  returnFocus: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onExited: () => void;
}) {
  // Mantine fixes the role of its dialog to "dialog"; a confirmation of a deletion is an alert
  // dialog. Set when the content mounts.
  const markRole = useCallback((element: HTMLElement | null) => {
    element?.setAttribute('role', 'alertdialog');
  }, []);

  return (
    <Modal.Root
      opened={opened}
      onClose={() => {
        if (!busy) onClose();
      }}
      returnFocus={returnFocus}
      onExitTransitionEnd={onExited}
    >
      <Modal.Overlay />
      <Modal.Content ref={markRole}>
        <Modal.Header>
          <Modal.Title>{t('web.links.deleteTitle')}</Modal.Title>
          <Modal.CloseButton aria-label={t('web.close')} />
        </Modal.Header>
        <Modal.Body>
          {link === undefined ? null : (
            <Stack gap="sm">
              <div>
                <Text fw={700} size="sm">
                  {displayShortUrl(link.shortUrl)}
                </Text>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {link.title ?? link.url}
                </Text>
                <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                  {link.url}
                </Text>
              </div>
              <Text size="sm" c="dimmed">
                {t('web.links.deleteWarning')}
              </Text>
              <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={onClose} disabled={busy}>
                  {t('web.links.cancel')}
                </Button>
                <Button color="red" onClick={onConfirm} loading={busy} aria-busy={busy}>
                  {t('web.links.deleteConfirm')}
                </Button>
              </Group>
            </Stack>
          )}
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
