import { Alert, Button, Group, Modal, Stack, TextInput } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { linkSchema, type LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useSite } from '../api/queries.js';
import { LinkResult } from './LinkResult.js';
import {
  checkTypedUrl,
  createBody,
  mapFieldErrors,
  retryText,
  type LinkField,
  type LinkFieldErrors,
} from './linkForm.js';

const ORDER: readonly LinkField[] = ['url', 'keyword', 'title'];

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

/** A failure that sits beside no field: a 429 names when to try again. */
export function FormFailure({ error }: { error: ApiError }) {
  return (
    <Alert color="red" role="alert">
      {error.status === 429 ? (
        retryText(error.retryAfter)
      ) : (
        <>
          <b>{error.title}</b>
          <br />
          {error.detail}
        </>
      )}
    </Alert>
  );
}

type Outcome = { link: LinkBody; existing: boolean };

function CreateForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const publicUrl = useSite().data?.publicUrl;
  const [url, setUrl] = useState('');
  const [keyword, setKeyword] = useState('');
  const [title, setTitle] = useState('');
  const [errors, setErrors] = useState<LinkFieldErrors>({});
  const [failure, setFailure] = useState<ApiError | undefined>();
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  const formRef = useRef<HTMLFormElement>(null);

  const create = useMutation({
    mutationFn: async (body: ReturnType<typeof createBody>): Promise<Outcome> => {
      let status = 201;
      const link = await api('POST', '/links', {
        body,
        schema: linkSchema,
        onStatus: (code) => {
          status = code;
        },
      });
      return { link, existing: status === 200 };
    },
  });

  /** After the re-render that shows the errors. */
  function focusFirst(found: LinkFieldErrors) {
    const first = ORDER.find((field) => found[field] !== undefined);
    if (first === undefined) return;
    setTimeout(() => {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
    }, 0);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    setFailure(undefined);
    const checked = checkTypedUrl(url, publicUrl);
    if (!checked.ok) {
      const found = { url: checked.message };
      setErrors(found);
      focusFirst(found);
      return;
    }
    setErrors({});
    try {
      const result = await create.mutateAsync(createBody({ url: checked.url, keyword, title }));
      setOutcome(result);
      await queryClient.invalidateQueries({ queryKey: queryKeys.links });
    } catch (caught) {
      const error = asApiError(caught);
      const found = mapFieldErrors(error);
      if (Object.keys(found).length > 0) {
        setErrors(found);
        focusFirst(found);
      } else {
        setFailure(error);
      }
    }
  }

  if (outcome !== undefined) {
    return <LinkResult link={outcome.link} existing={outcome.existing} onClose={onClose} />;
  }

  return (
    <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
      <Stack gap="sm">
        {failure === undefined ? null : <FormFailure error={failure} />}
        <TextInput
          name="url"
          label={t('web.links.longUrl')}
          description={t('web.links.longUrlHint')}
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
          data-autofocus
        />
        <TextInput
          name="keyword"
          label={t('web.links.keywordOptional')}
          description={t('web.links.keywordHint')}
          value={keyword}
          onChange={(event) => {
            setKeyword(event.currentTarget.value);
          }}
          error={errors.keyword}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
        <TextInput
          name="title"
          label={t('web.links.titleOptional')}
          description={t('web.links.titleHint')}
          placeholder={t('web.links.titlePlaceholder')}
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
          <Button type="submit" loading={create.isPending} aria-busy={create.isPending}>
            {t('web.links.shorten')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/**
 * The Add link dialog. The form is mounted fresh for each opening. Focus is trapped inside, moves
 * to the first field, and returns to the opener when the dialog closes.
 */
export function CreateLinkDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  return (
    <Modal.Root opened={opened} onClose={onClose}>
      <Modal.Overlay />
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>{t('web.links.addTitle')}</Modal.Title>
          <Modal.CloseButton aria-label={t('web.close')} />
        </Modal.Header>
        <Modal.Body>
          <CreateForm onClose={onClose} />
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
