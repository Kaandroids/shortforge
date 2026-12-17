import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { linkSchema, type LinkBody } from '../../shared/links.js';
import { formatCount } from '../../shared/format.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useSite } from '../api/queries.js';
import { useFormatDateTime } from '../app/dates.js';
import { notifyError, notifySuccess } from '../app/notify.js';
import { FormFailure } from './CreateLinkDialog.js';
import { displayShortUrl } from './display.js';
import {
  checkTypedUrl,
  editBody,
  mapFieldErrors,
  type LinkField,
  type LinkFieldErrors,
} from './linkForm.js';

const ORDER: readonly LinkField[] = ['keyword', 'url', 'title'];

function asApiError(caught: unknown): ApiError {
  return caught instanceof ApiError
    ? caught
    : new ApiError({
        status: 500,
        slug: 'server-error',
        title: t('problem.server-error.title'),
        detail: t('problem.server-error.detail'),
      });
}

function EditForm({
  link,
  onClose,
  onSaved,
}: {
  link: LinkBody;
  onClose: () => void;
  onSaved: ((link: LinkBody) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const formatDateTime = useFormatDateTime();
  const publicUrl = useSite().data?.publicUrl;
  const [keyword, setKeyword] = useState(link.keyword);
  const [url, setUrl] = useState(link.url);
  const [title, setTitle] = useState(link.title ?? '');
  const [errors, setErrors] = useState<LinkFieldErrors>({});
  const [failure, setFailure] = useState<ApiError | undefined>();
  const formRef = useRef<HTMLFormElement>(null);

  const save = useMutation({
    mutationFn: (body: ReturnType<typeof editBody>) =>
      api('PATCH', `/links/${link.id}`, { body, schema: linkSchema }),
  });

  function focusFirst(found: LinkFieldErrors) {
    const first = ORDER.find((field) => found[field] !== undefined);
    if (first === undefined) return;
    setTimeout(() => {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
    }, 0);
  }

  async function refetch() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.links });
    await queryClient.invalidateQueries({ queryKey: ['link', link.id] });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setFailure(undefined);
    // A URL left as it is stays as it is, even when it would not pass today's rules.
    let sentUrl = link.url;
    if (url.trim() !== link.url) {
      const checked = checkTypedUrl(url, publicUrl);
      if (!checked.ok) {
        const found = { url: checked.message };
        setErrors(found);
        focusFirst(found);
        return;
      }
      sentUrl = checked.url;
    }
    setErrors({});
    try {
      const saved = await save.mutateAsync(editBody(link, { url: sentUrl, keyword, title }));
      notifySuccess(t('web.links.updated'));
      onSaved?.(saved);
      onClose();
      await refetch();
    } catch (caught) {
      const error = asApiError(caught);
      if (error.status === 404) {
        notifyError(error.title, error.detail);
        onClose();
        await refetch();
        return;
      }
      const found = mapFieldErrors(error);
      if (Object.keys(found).length > 0) {
        setErrors(found);
        focusFirst(found);
      } else {
        setFailure(error);
      }
    }
  }

  const changed = keyword.trim() !== link.keyword;

  return (
    <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
      <Stack gap="sm">
        {failure === undefined ? null : <FormFailure error={failure} />}
        <Text size="xs" c="dimmed">
          {t('web.links.editMeta', {
            date: formatDateTime(link.createdAt),
            user: link.createdBy?.username ?? t('web.links.deletedUser'),
            clicks: formatCount(link.clickCount),
          })}
        </Text>
        <TextInput
          name="keyword"
          label={t('web.links.editKeyword')}
          value={keyword}
          onChange={(event) => {
            setKeyword(event.currentTarget.value);
          }}
          error={errors.keyword}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          withAsterisk={false}
          data-autofocus
        />
        {/* The region exists before its text does, so that the change is announced. */}
        <div role="status">
          {changed ? (
            <Alert color="yellow" p="xs">
              {t('web.links.keywordChanged', { oldShortUrl: displayShortUrl(link.shortUrl) })}
            </Alert>
          ) : null}
        </div>
        <TextInput
          name="url"
          label={t('web.links.editUrl')}
          value={url}
          onChange={(event) => {
            setUrl(event.currentTarget.value);
          }}
          error={errors.url}
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          required
          withAsterisk={false}
        />
        <TextInput
          name="title"
          label={t('web.links.editTitleField')}
          value={title}
          onChange={(event) => {
            setTitle(event.currentTarget.value);
          }}
          error={errors.title}
          autoComplete="off"
        />
        <Group justify="flex-end" mt="xs">
          <Button variant="default" onClick={onClose}>
            {t('web.links.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} aria-busy={save.isPending}>
            {t('web.links.save')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/**
 * The Edit link dialog. `link` stays set until the dialog has faded out (`onExited`), so the form
 * does not vanish during the transition. Focus is trapped, starts on the keyword and returns to
 * the opener on close.
 */
export function EditLinkDialog({
  link,
  opened,
  onClose,
  onExited,
  onSaved,
}: {
  link: LinkBody | undefined;
  opened: boolean;
  onClose: () => void;
  onExited?: () => void;
  onSaved?: (link: LinkBody) => void;
}) {
  return (
    <Modal.Root opened={opened} onClose={onClose} onExitTransitionEnd={onExited}>
      <Modal.Overlay />
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>{t('web.links.editTitle')}</Modal.Title>
          <Modal.CloseButton aria-label={t('web.close')} />
        </Modal.Header>
        <Modal.Body>
          {link === undefined ? null : <EditForm link={link} onClose={onClose} onSaved={onSaved} />}
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
