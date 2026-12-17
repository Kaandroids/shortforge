import { notifications } from '@mantine/notifications';
import { t } from '../../shared/strings.js';

/** How long a success notification stays. */
export const SUCCESS_MS = 5_000;

const closeButtonProps = { 'aria-label': t('web.close') };

/** A success notification: announced politely, closes by itself after 5 seconds. */
export function notifySuccess(message: string): void {
  notifications.show({
    message,
    color: 'green',
    autoClose: SUCCESS_MS,
    role: 'status',
    closeButtonProps,
  });
}

/** An error notification: announced at once, stays until the user closes it. */
export function notifyError(title: string, message: string): void {
  notifications.show({
    title,
    message,
    color: 'red',
    autoClose: false,
    role: 'alert',
    closeButtonProps,
  });
}
