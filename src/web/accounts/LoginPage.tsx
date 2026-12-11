import { Alert, Button, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { userRefSchema } from '../../shared/accounts.js';
import { setupStatusSchema } from '../../shared/site.js';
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

type Field = 'username' | 'password';

function retryText(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 60) / 60));
  return minutes === 1 ? t('web.login.retry1') : t('web.login.retry', { minutes });
}

/** The sign-in screen: outside the shell, sending JSON to `POST /session`, never a page post. */
export function LoginPage() {
  usePageTitle(t('web.login.title'));
  const siteName = useSiteName();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const location = useLocation() as { pathname: string; search: string; state: LoginState | null };
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<ApiError | undefined>();
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Whoever was signed in before leaves nothing behind; the site is public and stays.
  useEffect(() => {
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.site[0] });
  }, [queryClient]);

  // While no user exists, sign-in is not possible: the setup screen takes over. The status is read
  // once and not cached, so that a visit right after setup cannot see an old answer. A failed read
  // leaves the form as it is.
  useEffect(() => {
    let current = true;
    api('GET', '/setup', { schema: setupStatusSchema })
      .then((status) => {
        if (current && status.required) void navigate('/setup', { replace: true });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [navigate]);

  // The notice is kept here and taken out of the history entry, which a reload would keep.
  const [notice] = useState(location.state?.notice);
  useEffect(() => {
    if (location.state?.notice !== undefined) {
      void navigate({ pathname: location.pathname, search: location.search }, { replace: true });
    }
  }, [location.pathname, location.search, location.state, navigate]);

  function focusField(field: Field) {
    // After the re-render that shows the error.
    setTimeout(() => {
      (field === 'username' ? usernameRef : passwordRef).current?.focus();
    }, 0);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFailure(undefined);
    const found: Partial<Record<Field, string>> = {};
    if (username.trim() === '') found.username = t('web.login.usernameRequired');
    if (password === '') found.password = t('web.login.passwordRequired');
    setErrors(found);
    if (found.username !== undefined || found.password !== undefined) {
      focusField(found.username === undefined ? 'password' : 'username');
      return;
    }
    setBusy(true);
    try {
      await api('POST', '/session', {
        body: { username, password },
        schema: userRefSchema,
        on401: 'throw',
      });
    } catch (caught) {
      setBusy(false);
      if (!(caught instanceof ApiError)) throw caught;
      if (caught.status === 400 && caught.errors.length > 0) {
        const byField = caught.fieldErrors();
        const next: Partial<Record<Field, string>> = {};
        for (const field of ['username', 'password'] as const) {
          const message = byField[field];
          if (message !== undefined) next[field] = message;
        }
        if (Object.keys(next).length > 0) {
          setErrors(next);
          focusField(next.username === undefined ? 'password' : 'username');
          return;
        }
      }
      setFailure(caught);
      // The username stays; a refused password is typed again.
      if (caught.status === 401 || caught.status === 429) {
        setPassword('');
        focusField('password');
      }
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
      {notice === undefined || failure !== undefined ? null : (
        <Alert color={notice === 'sessionEnded' ? 'blue' : 'green'} role="status" mb="md">
          {t(noticeKeys[notice])}
        </Alert>
      )}
      {failure === undefined ? null : (
        <Alert color="red" role="alert" mb="md">
          {failure.status === 429 ? (
            retryText(failure.retryAfter)
          ) : failure.status === 401 ? (
            failure.title
          ) : (
            <>
              <b>{failure.title}</b>
              <br />
              {failure.detail}
            </>
          )}
        </Alert>
      )}
      <form noValidate onSubmit={(event) => void submit(event)}>
        <Stack>
          <TextInput
            ref={usernameRef}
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
            error={errors.username}
          />
          <PasswordInput
            ref={passwordRef}
            name="password"
            value={password}
            onChange={(event) => {
              setPassword(event.currentTarget.value);
            }}
            label={t('web.login.password')}
            autoComplete="current-password"
            required
            withAsterisk={false}
            error={errors.password}
            // Mantine's password field leaves aria-invalid to the caller.
            aria-invalid={errors.password === undefined ? undefined : true}
          />
          <Button type="submit" fullWidth loading={busy} aria-busy={busy}>
            {t('web.login.submit')}
          </Button>
        </Stack>
      </form>
    </>
  );
}
