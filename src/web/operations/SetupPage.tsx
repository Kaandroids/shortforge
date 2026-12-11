import {
  Alert,
  Button,
  Code,
  Loader,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { passwordSchema, usernameSchema } from '../../shared/accounts.js';
import { setupDoneSchema, siteNameSchema } from '../../shared/site.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useSetupStatus, useSiteName } from '../api/queries.js';
import { usePageTitle } from '../app/Page.js';
import type { LoginState } from '../app/next.js';

type Field = 'token' | 'siteName' | 'username' | 'password' | 'repeat';

function retryText(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 60) / 60));
  return minutes === 1 ? t('web.setup.retry1') : t('web.setup.retry', { minutes });
}

/** The first-run setup screen: outside the shell, for as long as no user exists. */
export function SetupPage() {
  usePageTitle(t('web.setup.title'));
  const status = useSetupStatus();

  if (status.isPending) {
    return (
      <Stack align="center" gap="xs">
        <Loader role="status" aria-label={t('web.loading')} />
        <Text size="sm" c="dimmed">
          {t('web.loadingText')}
        </Text>
      </Stack>
    );
  }
  if (status.data?.required === false) return <Navigate to="/login" replace />;
  return <SetupForm statusError={status.error instanceof ApiError ? status.error : undefined} />;
}

function SetupForm({ statusError }: { statusError: ApiError | undefined }) {
  const siteNameNow = useSiteName();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [token, setToken] = useState('');
  const [siteName, setSiteName] = useState(siteNameNow);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<ApiError | undefined>(statusError);
  const [busy, setBusy] = useState(false);

  function check(): Partial<Record<Field, string>> {
    const found: Partial<Record<Field, string>> = {};
    if (!siteNameSchema.safeParse(siteName).success) {
      found.siteName = t('site.nameInvalid');
    }
    if (!usernameSchema.safeParse(username).success) {
      found.username = t('accounts.usernameInvalid');
    }
    if (!passwordSchema.safeParse(password).success) {
      found.password = t('accounts.passwordInvalid');
    } else if (repeat !== password) {
      found.repeat = t('web.setup.mismatch');
    }
    return found;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(undefined);
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('POST', '/setup', {
        body: { token, siteName, username, password },
        schema: setupDoneSchema,
        on401: 'throw',
      });
    } catch (caught) {
      setBusy(false);
      if (!(caught instanceof ApiError)) throw caught;
      if (caught.status === 400 && caught.errors.length > 0) {
        const byField = caught.fieldErrors();
        const next: Partial<Record<Field, string>> = {};
        for (const field of ['token', 'siteName', 'username', 'password'] as const) {
          const message = byField[field];
          if (message !== undefined) next[field] = message;
        }
        if (Object.keys(next).length > 0) {
          setErrors(next);
          return;
        }
      }
      if (caught.status === 409 && caught.fieldErrors()['username'] !== undefined) {
        setErrors({ username: caught.fieldErrors()['username'] });
        return;
      }
      setFailure(caught);
      return;
    }
    // The sign-in screen shows the name that was just chosen.
    await queryClient.invalidateQueries({ queryKey: queryKeys.site });
    const state: LoginState = { notice: 'setupDone' };
    void navigate('/login', { replace: true, state });
  }

  const tokenRejected = failure?.status === 403;

  return (
    <>
      <Title order={1} size="h2">
        {t('web.setup.heading', { site: siteNameNow })}
      </Title>
      <Text size="sm" c="dimmed" mb="md">
        {t('web.setup.subtitle')}
      </Text>
      <Alert color="blue" role="note" mb="md">
        {t('web.setup.logHelpBefore')}
        <Code>{t('web.setup.logCommand')}</Code>
        {t('web.setup.logHelpAfter')}
      </Alert>
      {failure === undefined ? null : (
        <Alert color="red" role="alert" mb="md">
          {failure.status === 429 ? (
            retryText(failure.retryAfter)
          ) : failure.status === 403 ? (
            <>
              <b>{failure.title}</b>
              <br />
              {failure.detail}
            </>
          ) : (
            failure.title
          )}
        </Alert>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput
            name="token"
            value={token}
            onChange={(event) => {
              setToken(event.currentTarget.value);
            }}
            label={t('web.setup.token')}
            ff="monospace"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            error={tokenRejected ? t('setup.tokenInvalid') : errors.token}
          />
          <TextInput
            name="siteName"
            value={siteName}
            onChange={(event) => {
              setSiteName(event.currentTarget.value);
            }}
            label={t('web.setup.siteName')}
            description={t('web.setup.siteNameHint')}
            autoComplete="off"
            required
            error={errors.siteName}
          />
          <TextInput
            name="username"
            value={username}
            onChange={(event) => {
              setUsername(event.currentTarget.value);
            }}
            label={t('web.setup.username')}
            description={t('web.setup.usernameHint')}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            error={errors.username}
          />
          <PasswordInput
            name="password"
            value={password}
            onChange={(event) => {
              setPassword(event.currentTarget.value);
            }}
            label={t('web.setup.password')}
            description={t('web.setup.passwordHint')}
            autoComplete="new-password"
            required
            error={errors.password}
            // Mantine's password field leaves aria-invalid to the caller.
            aria-invalid={errors.password === undefined ? undefined : true}
          />
          <PasswordInput
            name="repeat"
            value={repeat}
            onChange={(event) => {
              setRepeat(event.currentTarget.value);
            }}
            label={t('web.setup.repeat')}
            autoComplete="new-password"
            required
            error={errors.repeat}
            aria-invalid={errors.repeat === undefined ? undefined : true}
          />
          <Button type="submit" fullWidth loading={busy}>
            {t('web.setup.submit')}
          </Button>
        </Stack>
      </form>
    </>
  );
}
