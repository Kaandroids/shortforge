import { Alert, Button, Stack, Text } from '@mantine/core';
import { t } from '../../shared/strings.js';
import type { ApiError } from '../api/client.js';

/** The seconds a 503 asks the browser to wait; the statistics gate says 5. */
const DEFAULT_WAIT = 5;

/**
 * A failed statistics read: a link that is gone, a busy server (503 with its `Retry-After`), a
 * limit (429) or anything else, with the request id and a "Try again" button where trying again
 * can help.
 */
export function StatsFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  if (error.status === 404) return <Text c="dimmed">{t('web.stats.linkGone')}</Text>;
  const message =
    error.status === 429
      ? t('web.stats.tooMany')
      : error.status === 503
        ? t('web.stats.busy', { seconds: error.retryAfter ?? DEFAULT_WAIT })
        : t('web.stats.loadFailed');
  return (
    <Stack gap="sm" align="flex-start">
      <Alert color="red" role="alert" w="100%">
        {message}
        {error.requestId === undefined ? null : (
          <>
            {' '}
            {t('web.requestId')} <code>{error.requestId}</code>
          </>
        )}
      </Alert>
      {error.status === 429 ? null : (
        <Button variant="default" onClick={onRetry}>
          {t('web.tryAgain')}
        </Button>
      )}
    </Stack>
  );
}
