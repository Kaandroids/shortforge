import { Alert } from '@mantine/core';
import type { ApiError } from '../api/client.js';
import { retryText } from './linkForm.js';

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
