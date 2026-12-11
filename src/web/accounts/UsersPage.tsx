import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Pagination,
  PasswordInput,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  VisuallyHidden,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { passwordSchema, userSchema, usernameSchema } from '../../shared/accounts.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useMe, useUsers } from '../api/queries.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { useFormatDateTime } from '../app/dates.js';

type User = z.infer<typeof userSchema>;

type Dialog = { kind: 'add' } | { kind: 'reset'; user: User } | { kind: 'delete'; user: User };

type Field = 'username' | 'password' | 'currentPassword';
type FieldErrors = Partial<Record<Field, string>>;

function retryText(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 60) / 60));
  return minutes === 1 ? t('web.users.retry1') : t('web.users.retry', { minutes });
}

/** The error of a failed action that does not belong to one field. */
function ActionError({ error }: { error: ApiError }) {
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

/**
 * The state every dialog form shares: field errors, the failure that is not a field's, and the
 * action. The form is mounted fresh for each opening, so nothing stays after it closes.
 */
function useActionForm(
  formRef: RefObject<HTMLFormElement | null>,
  fields: readonly Field[],
  action: () => Promise<void>,
) {
  const [errors, setErrors] = useState<FieldErrors>({});
  /** After the re-render that shows the error. */
  function focus(field: Field) {
    setTimeout(() => {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
    }, 0);
  }
  const mutation = useMutation({ mutationFn: action });
  const failure = mutation.error === null ? undefined : asApiError(mutation.error);

  /** Runs `action` after the browser checks; field errors from the server go beside their fields. */
  async function run(found: FieldErrors): Promise<void> {
    setErrors(found);
    const first = fields.find((field) => found[field] !== undefined);
    if (first !== undefined) {
      focus(first);
      return;
    }
    try {
      await mutation.mutateAsync();
    } catch (caught) {
      const error = asApiError(caught);
      const byField = error.status === 400 ? error.fieldErrors() : {};
      const next: FieldErrors = {};
      for (const field of fields) {
        const message = byField[field];
        if (message !== undefined) next[field] = message;
      }
      if (error.status === 409 && error.errors.length > 0) {
        const message = error.fieldErrors()['username'];
        if (message !== undefined && fields.includes('username')) next.username = message;
      }
      const shown = Object.keys(next).length > 0;
      if (shown) {
        setErrors(next);
        focus(fields.find((field) => next[field] !== undefined) ?? 'currentPassword');
      }
      // An error that sits beside a field is not repeated as a notice.
      if (shown) mutation.reset();
    }
  }
  return { errors, busy: mutation.isPending, failure, run };
}

function FormFooter({
  busy,
  submit,
  color,
  onClose,
}: {
  busy: boolean;
  submit: string;
  color?: string;
  onClose: () => void;
}) {
  return (
    <Group justify="flex-end" mt="xs">
      <Button variant="default" onClick={onClose}>
        {t('web.users.cancel')}
      </Button>
      <Button type="submit" color={color} loading={busy} aria-busy={busy}>
        {submit}
      </Button>
    </Group>
  );
}

function OwnPasswordField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  return (
    <PasswordInput
      name="currentPassword"
      label={t('web.users.yourPassword')}
      description={t('web.users.yourPasswordHint')}
      value={value}
      onChange={(event) => {
        onChange(event.currentTarget.value);
      }}
      autoComplete="current-password"
      error={error}
      aria-invalid={error === undefined ? undefined : true}
      required
      withAsterisk={false}
    />
  );
}

/** The checks of the browser for the caller's own password. */
function checkOwn(currentPassword: string): string | undefined {
  return currentPassword === '' ? t('web.users.yourPasswordRequired') : undefined;
}

function AddUserForm({ onDone, onClose }: { onDone: (user: User) => void; onClose: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const form = useActionForm(formRef, ['username', 'password', 'currentPassword'], async () => {
    const created = await api('POST', '/users', {
      body: { username: username.trim(), password, currentPassword },
      schema: userSchema,
    });
    onDone(created);
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.busy) return;
    const found: FieldErrors = {};
    if (!usernameSchema.safeParse(username.trim()).success) {
      found.username = t('accounts.usernameInvalid');
    }
    if (!passwordSchema.safeParse(password).success) found.password = t('accounts.passwordInvalid');
    const own = checkOwn(currentPassword);
    if (own !== undefined) found.currentPassword = own;
    await form.run(found);
  }

  return (
    <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
      <Stack>
        {form.failure === undefined ? null : <ActionError error={form.failure} />}
        <TextInput
          name="username"
          label={t('web.users.username')}
          description={t('web.users.usernameHint')}
          value={username}
          onChange={(event) => {
            setUsername(event.currentTarget.value);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          error={form.errors.username}
          required
          withAsterisk={false}
          data-autofocus
        />
        <PasswordInput
          name="password"
          label={t('web.users.password')}
          description={t('web.users.passwordHint')}
          value={password}
          onChange={(event) => {
            setPassword(event.currentTarget.value);
          }}
          autoComplete="new-password"
          error={form.errors.password}
          aria-invalid={form.errors.password === undefined ? undefined : true}
          required
          withAsterisk={false}
        />
        <OwnPasswordField
          value={currentPassword}
          onChange={setCurrentPassword}
          error={form.errors.currentPassword}
        />
        <FormFooter busy={form.busy} submit={t('web.users.add')} onClose={onClose} />
      </Stack>
    </form>
  );
}

function ResetForm({
  user,
  onDone,
  onClose,
}: {
  user: User;
  onDone: (revoked: boolean) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [revokeApiKeys, setRevokeApiKeys] = useState(true);
  const [currentPassword, setCurrentPassword] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const form = useActionForm(formRef, ['password', 'currentPassword'], async () => {
    await api('POST', `/users/${user.id}/password`, {
      body: { password, currentPassword, revokeApiKeys },
    });
    onDone(revokeApiKeys);
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.busy) return;
    const found: FieldErrors = {};
    if (!passwordSchema.safeParse(password).success) found.password = t('accounts.passwordInvalid');
    const own = checkOwn(currentPassword);
    if (own !== undefined) found.currentPassword = own;
    await form.run(found);
  }

  return (
    <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
      <Stack>
        {form.failure === undefined ? null : <ActionError error={form.failure} />}
        <PasswordInput
          name="password"
          label={t('web.users.newPassword', { name: user.username })}
          description={t('web.users.newPasswordHint', { name: user.username })}
          value={password}
          onChange={(event) => {
            setPassword(event.currentTarget.value);
          }}
          autoComplete="new-password"
          error={form.errors.password}
          aria-invalid={form.errors.password === undefined ? undefined : true}
          required
          withAsterisk={false}
          data-autofocus
        />
        <Checkbox
          label={t('web.users.revokeKeys')}
          description={t('web.users.revokeKeysHint', { name: user.username })}
          checked={revokeApiKeys}
          onChange={(event) => {
            setRevokeApiKeys(event.currentTarget.checked);
          }}
        />
        <OwnPasswordField
          value={currentPassword}
          onChange={setCurrentPassword}
          error={form.errors.currentPassword}
        />
        <FormFooter busy={form.busy} submit={t('web.users.reset')} onClose={onClose} />
      </Stack>
    </form>
  );
}

function DeleteForm({
  user,
  onDone,
  onClose,
}: {
  user: User;
  onDone: () => void;
  onClose: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const form = useActionForm(formRef, ['currentPassword'], async () => {
    await api('DELETE', `/users/${user.id}`, { body: { currentPassword } });
    onDone();
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.busy) return;
    const own = checkOwn(currentPassword);
    await form.run(own === undefined ? {} : { currentPassword: own });
  }

  return (
    <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
      <Stack>
        {form.failure === undefined ? null : <ActionError error={form.failure} />}
        <Text size="sm">{t('web.users.deleteText', { name: user.username })}</Text>
        <OwnPasswordField
          value={currentPassword}
          onChange={setCurrentPassword}
          error={form.errors.currentPassword}
        />
        <FormFooter
          busy={form.busy}
          submit={t('web.users.deleteSubmit')}
          color="red"
          onClose={onClose}
        />
      </Stack>
    </form>
  );
}

const controlLabels = {
  first: t('web.users.pageFirst'),
  previous: t('web.users.pagePrevious'),
  next: t('web.users.pageNext'),
  last: t('web.users.pageLast'),
} as const;

function dialogTitle(dialog: Dialog): string {
  if (dialog.kind === 'add') return t('web.users.addTitle');
  const name = dialog.user.username;
  return dialog.kind === 'reset'
    ? t('web.users.resetTitle', { name })
    : t('web.users.deleteTitle', { name });
}

function ListSkeleton() {
  return (
    <Table aria-busy="true" aria-label={t('web.loading')}>
      <Table.Tbody>
        {[0, 1, 2].map((row) => (
          <Table.Tr key={row}>
            {[0, 1, 2].map((cell) => (
              <Table.Td key={cell}>
                <Skeleton height={14} width="70%" />
              </Table.Td>
            ))}
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** The Users screen: the list and the dialogs that add, reset and delete users. */
export function UsersPage() {
  usePageTitle(t('web.users.title'));
  const queryClient = useQueryClient();
  const formatDateTime = useFormatDateTime();
  const me = useMe();
  const [page, setPage] = useState(1);
  const users = useUsers(page);
  // The last dialog stays in state until its exit transition ends, so its text does not vanish
  // while it fades out; `open` says whether it is shown.
  const [dialog, setDialog] = useState<Dialog | undefined>();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | undefined>();
  const status = useRef<HTMLDivElement>(null);
  // Mantine fixes the role of its dialog to "dialog"; the confirmation of a deletion is an alert
  // dialog. Set when the content mounts, and again when the kind of dialog changes.
  const kind = dialog?.kind;
  const markRole = useCallback(
    (element: HTMLElement | null) => {
      element?.setAttribute('role', kind === 'delete' ? 'alertdialog' : 'dialog');
    },
    [kind],
  );

  function show(next: Dialog) {
    setDone('');
    setDialog(next);
    setOpen(true);
  }

  const totalPages = users.data?.totalPages ?? 1;

  async function finish(message: string, removed = false) {
    setOpen(false);
    // The last user of the last page is gone: show the page before it.
    if (removed && page > 1 && (users.data?.items.length ?? 0) === 1) setPage(page - 1);
    setDone(message);
    await queryClient.invalidateQueries({ queryKey: queryKeys.users });
    // The button that opened a delete dialog is gone with its row: the result is announced
    // in the status region, which takes the focus.
    if (removed) status.current?.focus();
  }

  const close = () => {
    setOpen(false);
  };

  const rows = users.data?.items ?? [];
  const ownId = me.data?.id;
  const totalItems = users.data?.totalItems ?? 0;

  return (
    <>
      <Group justify="space-between" align="center" mb="xs">
        <PageHeading>{t('web.users.title')}</PageHeading>
        <Button
          onClick={() => {
            show({ kind: 'add' });
          }}
        >
          {t('web.users.add')}
        </Button>
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        {t('web.users.intro')}
      </Text>
      <div role="status" ref={status} tabIndex={-1} className="users-status">
        {done === undefined || done === '' ? null : (
          <Alert color="green" mb="md">
            {done}
          </Alert>
        )}
      </div>
      {users.isPending ? <ListSkeleton /> : null}
      {users.isError ? (
        <>
          <Alert color="red" role="alert" mb="md">
            <b>{t('web.users.loadFailed')}</b>
            <br />
            {asApiError(users.error).detail}
            {asApiError(users.error).requestId === undefined ? null : (
              <>
                {' '}
                {t('web.requestId')} <code>{asApiError(users.error).requestId}</code>
              </>
            )}
          </Alert>
          <Button
            variant="default"
            onClick={() => {
              void users.refetch();
            }}
          >
            {t('web.tryAgain')}
          </Button>
        </>
      ) : null}
      {users.isSuccess ? (
        <>
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{t('web.users.username')}</Table.Th>
                  <Table.Th scope="col">{t('web.users.created')}</Table.Th>
                  <Table.Th scope="col">{t('web.users.lastLogin')}</Table.Th>
                  <Table.Th scope="col">
                    <VisuallyHidden>{t('web.users.actions')}</VisuallyHidden>
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((user) => {
                  const own = user.id === ownId;
                  return (
                    <Table.Tr key={user.id}>
                      <Table.Td>
                        {user.username}
                        {own ? (
                          <Badge ml="xs" variant="light" size="sm">
                            {t('web.users.you')}
                          </Badge>
                        ) : null}
                      </Table.Td>
                      <Table.Td>{formatDateTime(user.createdAt)}</Table.Td>
                      <Table.Td>
                        {user.lastLoginAt === null ? (
                          <Text span c="dimmed">
                            {t('web.users.never')}
                          </Text>
                        ) : (
                          formatDateTime(user.lastLoginAt)
                        )}
                      </Table.Td>
                      <Table.Td>
                        {own ? (
                          <Text component={Link} to="/account" size="sm">
                            {t('web.users.accountLink')}
                          </Text>
                        ) : (
                          <Group gap="xs" wrap="nowrap">
                            <Button
                              variant="default"
                              size="xs"
                              aria-label={t('web.users.resetFor', { name: user.username })}
                              onClick={() => {
                                show({ kind: 'reset', user });
                              }}
                            >
                              {t('web.users.reset')}
                            </Button>
                            <Button
                              variant="outline"
                              color="red"
                              size="xs"
                              aria-label={t('web.users.deleteFor', { name: user.username })}
                              onClick={() => {
                                show({ kind: 'delete', user });
                              }}
                            >
                              {t('web.users.delete')}
                            </Button>
                          </Group>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {totalItems === 1 && rows.length === 1 ? (
            <Text size="sm" c="dimmed" mt="sm">
              {t('web.users.onlyYou')}
            </Text>
          ) : null}
          <Group justify="space-between" mt="sm">
            <Text size="sm" c="dimmed">
              {totalItems === 1
                ? t('web.users.count1')
                : t('web.users.count', { count: totalItems })}
            </Text>
            <Pagination
              total={Math.max(totalPages, 1)}
              value={page}
              onChange={setPage}
              aria-label={t('web.users.pages')}
              getControlProps={(control) => ({ 'aria-label': controlLabels[control] })}
              getItemProps={(number) => ({
                'aria-label': t('web.users.pageNumber', { page: number }),
              })}
            />
          </Group>
        </>
      ) : null}
      <Modal.Root
        opened={open}
        onClose={close}
        onExitTransitionEnd={() => {
          setDialog(undefined);
        }}
      >
        <Modal.Overlay />
        <Modal.Content ref={markRole}>
          <Modal.Header>
            <Modal.Title>{dialog === undefined ? '' : dialogTitle(dialog)}</Modal.Title>
            <Modal.CloseButton aria-label={t('web.users.close')} />
          </Modal.Header>
          <Modal.Body>
            {dialog?.kind === 'add' ? (
              <AddUserForm
                onClose={close}
                onDone={(user) => {
                  void finish(t('web.users.added', { name: user.username }));
                }}
              />
            ) : null}
            {dialog?.kind === 'reset' ? (
              <ResetForm
                user={dialog.user}
                onClose={close}
                onDone={(revoked) => {
                  void finish(
                    t(revoked ? 'web.users.resetDone' : 'web.users.resetDoneKeysKept', {
                      name: dialog.user.username,
                    }),
                  );
                }}
              />
            ) : null}
            {dialog?.kind === 'delete' ? (
              <DeleteForm
                user={dialog.user}
                onClose={close}
                onDone={() => {
                  void finish(t('web.users.deleted', { name: dialog.user.username }), true);
                }}
              />
            ) : null}
          </Modal.Body>
        </Modal.Content>
      </Modal.Root>
    </>
  );
}
