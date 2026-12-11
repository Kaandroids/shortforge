import { Alert, Button, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { userRefSchema } from '../../shared/accounts.js';
import { t, type StringKey } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useSiteName } from '../api/queries.js';
import { usePageTitle } from '../app/Page.js';
import { safeNext, type LoginNotice, type LoginState } from '../app/next.js';

const noticeKeys: Record<LoginNotice, StringKey> = {
  loggedOut: 'web.login.loggedOut',
  setupDone: 'web.login.setupDone',
  sessionEnded: 'web.login.sessionEnded',
};

// A plain sign-in form. The login screen replaces it with the limits, field errors and busy
// state of its own design.
export function LoginPage() {
  usePageTitle(t('web.login.title'));
  const siteName = useSiteName();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const { state } = useLocation() as { state: LoginState | null };
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | undefined>();

  // Whoever was signed in before leaves nothing behind; the site is public and stays.
  useEffect(() => {
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.site[0] });
  }, [queryClient]);

  const notice = state?.notice;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    try {
      await api('POST', '/session', {
        body: { username, password },
        schema: userRefSchema,
        on401: 'throw',
      });
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
      else throw caught;
      return;
    }
    void navigate(safeNext(params.get('next')), { replace: true });
  }

  return (
    <>
      <Title order={1} size="h2">
        {siteName}
      </Title>
      <Text size="sm" c="dimmed" mb="lg">
        {t('web.login.subtitle')}
      </Text>
      {notice === undefined || error !== undefined ? null : (
        <Alert color={notice === 'sessionEnded' ? 'blue' : 'green'} role="status" mb="md">
          {t(noticeKeys[notice])}
        </Alert>
      )}
      {error === undefined ? null : (
        <Alert color="red" role="alert" mb="md">
          {error.title}
        </Alert>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput
            name="username"
            value={username}
            onChange={(event) => {
              setUsername(event.currentTarget.value);
            }}
            label={t('web.login.username')}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            withAsterisk={false}
          />
          <PasswordInput
            name="password"
            value={password}
            onChange={(event) => {
              setPassword(event.currentTarget.value);
            }}
            label={t('web.login.password')}
            autoComplete="current-password"
            required
            withAsterisk={false}
          />
          <Button type="submit" fullWidth>
            {t('web.login.submit')}
          </Button>
        </Stack>
      </form>
    </>
  );
}
