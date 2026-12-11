import { Center, Loader, Paper, Stack, Text } from '@mantine/core';
import { Outlet } from 'react-router';
import { t } from '../../shared/strings.js';
import { useSiteSettled } from '../api/queries.js';

/**
 * The centred card of the screens outside the shell (login and setup). It waits for the site name,
 * so that the heading does not change under the reader; a failed `GET /site` does not hold it back.
 */
export function PublicLayout() {
  const settled = useSiteSettled();
  return (
    <Center mih="100vh" p="md">
      <Paper component="main" id="content" withBorder shadow="sm" p="xl" w="100%" maw={420}>
        {settled ? (
          <Outlet />
        ) : (
          <Stack align="center" gap="xs">
            <Loader role="status" aria-label={t('web.loading')} />
            <Text size="sm" c="dimmed">
              {t('web.loadingText')}
            </Text>
          </Stack>
        )}
      </Paper>
    </Center>
  );
}
