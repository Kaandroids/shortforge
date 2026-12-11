import { Alert, Button, Center, Code, Loader, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';
import { t } from '../../shared/strings.js';
import { ApiError } from '../api/client.js';
import { useMe, useSiteSettled } from '../api/queries.js';

/**
 * Loads the signed-in user before it shows its children. A 401 is handled by the API client, which
 * sends the browser to the login route; any other failure is shown with a way to try again.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const me = useMe();
  // The site name is part of the first picture; a failed `GET /site` falls back to the default.
  const siteSettled = useSiteSettled();
  if (me.isSuccess && siteSettled) return children;
  if (me.isError && !(me.error instanceof ApiError && me.error.status === 401)) {
    const error = me.error instanceof ApiError ? me.error : undefined;
    return (
      <Center component="main" id="content" p="xl">
        <div>
          <Title order={1} mb="sm">
            {error?.title ?? t('problem.server-error.title')}
          </Title>
          <Alert color="red" role="alert" mb="md">
            {error?.detail ?? t('problem.server-error.detail')}
            {error?.requestId === undefined ? null : (
              <Text size="xs" mt={4}>
                {t('web.requestId')} <Code>{error.requestId}</Code>
              </Text>
            )}
          </Alert>
          <Button
            variant="default"
            onClick={() => {
              void me.refetch();
            }}
          >
            {t('web.tryAgain')}
          </Button>
        </div>
      </Center>
    );
  }
  return (
    <Center mih="100vh" component="main" id="content">
      <Stack align="center" gap="xs">
        <Loader role="status" aria-label={t('web.loading')} />
        <Text size="sm" c="dimmed">
          {t('web.loadingText')}
        </Text>
      </Stack>
    </Center>
  );
}
