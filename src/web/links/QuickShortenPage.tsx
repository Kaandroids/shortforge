import { Button, Group, Paper, Stack, Text, TextInput } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { linkSchema, type LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { api, asApiError, type ApiError } from '../api/client.js';
import { queryKeys, useSite } from '../api/queries.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { FormFailure } from './FormFailure.js';
import { LinkResult } from './LinkResult.js';
import {
  checkTypedUrl,
  createBody,
  mapFieldErrors,
  type LinkField,
  type LinkFieldErrors,
} from './linkForm.js';

/**
 * Shorten ignores activation for this long after a pre-filled form appears, so that a click or
 * key press meant for the page the visitor came from cannot confirm it.
 */
export const CONFIRM_GUARD_MS = 500;

const ORDER: readonly LinkField[] = ['url', 'title', 'keyword'];

type Outcome = { link: LinkBody; existing: boolean };

function QuickForm({ initial }: { initial: { url: string; title: string; keyword: string } }) {
  const queryClient = useQueryClient();
  const publicUrl = useSite().data?.publicUrl;
  const [url, setUrl] = useState(initial.url);
  const [title, setTitle] = useState(initial.title);
  const [keyword, setKeyword] = useState(initial.keyword);
  const [errors, setErrors] = useState<LinkFieldErrors>({});
  const [failure, setFailure] = useState<ApiError | undefined>();
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  const formRef = useRef<HTMLFormElement>(null);
  // An empty form needs no guard: the user types before confirming.
  const prefilled = initial.url !== '' || initial.title !== '' || initial.keyword !== '';
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, []);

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
    if (prefilled && Date.now() - shownAt.current < CONFIRM_GUARD_MS) return;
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
    return (
      <LinkResult
        link={outcome.link}
        existing={outcome.existing}
        closeTo="/"
        closeLabel={t('web.quick.goToLinks')}
      />
    );
  }

  return (
    <Paper
      component="form"
      withBorder
      p="lg"
      ref={formRef}
      noValidate
      onSubmit={(event) => void submit(event)}
    >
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
        />
        <TextInput
          name="title"
          label={t('web.quick.titleLabel')}
          description={t('web.links.titleHint')}
          value={title}
          onChange={(event) => {
            setTitle(event.currentTarget.value);
          }}
          error={errors.title}
          autoComplete="off"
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
        <Group mt="xs">
          <Button type="submit" loading={create.isPending} aria-busy={create.isPending}>
            {t('web.links.shorten')}
          </Button>
          <Button variant="default" component={Link} to="/">
            {t('web.links.cancel')}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

/**
 * Quick shorten: the form the bookmarklet and the typed prefix lead to, pre-filled from the query
 * (`url`, `title`, `keyword`). Opening it creates nothing; the link is made by `POST /links` only
 * when the user confirms, and not within 500 ms of the form appearing. Shorten is never focused
 * on load.
 */
export function QuickShortenPage() {
  usePageTitle(t('web.quick.title'));
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const initial = {
    url: params.get('url') ?? '',
    title: params.get('title') ?? '',
    keyword: params.get('keyword') ?? '',
  };
  return (
    <div style={{ maxWidth: 620 }}>
      <PageHeading>{t('web.quick.title')}</PageHeading>
      <Text size="sm" c="dimmed" mb="md">
        {t('web.quick.intro')}
      </Text>
      <QuickForm key={search} initial={initial} />
    </div>
  );
}
