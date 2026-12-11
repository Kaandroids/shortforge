import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Code,
  CopyButton,
  Group,
  Modal,
  Paper,
  PasswordInput,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import {
  apiKeySchema,
  createdApiKeySchema,
  keyNameSchema,
  passwordSchema,
} from '../../shared/accounts.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useApiKeys } from '../api/queries.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { useFormatDate, useFormatDateTime } from '../app/dates.js';

type ApiKey = z.infer<typeof apiKeySchema>;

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

function retryText(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 60) / 60));
  return minutes === 1 ? t('web.account.retry1') : t('web.account.retry', { minutes });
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

/** Focus the field after the re-render that shows its error. */
function focusField(form: HTMLFormElement | null, name: string) {
  setTimeout(() => {
    form?.querySelector<HTMLInputElement>(`[name="${name}"]`)?.focus();
  }, 0);
}

type PasswordField = 'currentPassword' | 'newPassword';

function PasswordPanel() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [revokeApiKeys, setRevokeApiKeys] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<PasswordField, string>>>({});
  const [done, setDone] = useState<string | undefined>();
  const formRef = useRef<HTMLFormElement>(null);
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: () =>
      api('PATCH', '/me/password', { body: { currentPassword, newPassword, revokeApiKeys } }),
  });
  const failure = change.error === null ? undefined : asApiError(change.error);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending) return;
    setDone(undefined);
    const found: Partial<Record<PasswordField, string>> = {};
    if (currentPassword === '') found.currentPassword = t('web.account.currentPasswordRequired');
    if (!passwordSchema.safeParse(newPassword).success) {
      found.newPassword = t('accounts.passwordInvalid');
    }
    setErrors(found);
    const first = found.currentPassword === undefined ? 'newPassword' : 'currentPassword';
    if (Object.keys(found).length > 0) {
      change.reset();
      focusField(formRef.current, first);
      return;
    }
    const revoked = revokeApiKeys;
    try {
      await change.mutateAsync();
    } catch (caught) {
      const error = asApiError(caught);
      const byField = error.status === 400 ? error.fieldErrors() : {};
      const next: Partial<Record<PasswordField, string>> = {};
      if (byField['currentPassword'] !== undefined)
        next.currentPassword = byField['currentPassword'];
      if (byField['newPassword'] !== undefined) next.newPassword = byField['newPassword'];
      setErrors(next);
      // An error that sits beside a field is not repeated as a notice.
      if (Object.keys(next).length > 0) {
        change.reset();
        focusField(
          formRef.current,
          next.currentPassword === undefined ? 'newPassword' : 'currentPassword',
        );
      }
      return;
    }
    setErrors({});
    setCurrentPassword('');
    setNewPassword('');
    setRevokeApiKeys(false);
    setDone(t(revoked ? 'web.account.passwordChangedKeysRevoked' : 'web.account.passwordChanged'));
    // Keys revoked together with the password show as revoked.
    if (revoked) void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
  }

  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="account-password">
      <Title order={2} size="h3" id="account-password" mb="sm">
        {t('web.account.passwordHeading')}
      </Title>
      <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
        <Stack maw={340} align="stretch">
          {failure === undefined ? null : <ActionError error={failure} />}
          {done === undefined ? null : (
            <Alert color="green" role="status">
              {done}
            </Alert>
          )}
          <PasswordInput
            name="currentPassword"
            label={t('web.account.currentPassword')}
            value={currentPassword}
            onChange={(event) => {
              setCurrentPassword(event.currentTarget.value);
            }}
            autoComplete="current-password"
            error={errors.currentPassword}
            aria-invalid={errors.currentPassword === undefined ? undefined : true}
            required
            withAsterisk={false}
          />
          <PasswordInput
            name="newPassword"
            label={t('web.account.newPassword')}
            description={t('web.account.newPasswordHint')}
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.currentTarget.value);
            }}
            autoComplete="new-password"
            error={errors.newPassword}
            aria-invalid={errors.newPassword === undefined ? undefined : true}
            required
            withAsterisk={false}
          />
          <Checkbox
            label={t('web.account.revokeKeys')}
            description={t('web.account.revokeKeysHint')}
            checked={revokeApiKeys}
            onChange={(event) => {
              setRevokeApiKeys(event.currentTarget.checked);
            }}
          />
          <Group>
            <Button type="submit" loading={change.isPending} aria-busy={change.isPending}>
              {t('web.account.changePassword')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  );
}

type CreatedKey = z.infer<typeof createdApiKeySchema>;
type CreateField = 'name' | 'currentPassword';

/** The dialog that shows a new key. The key is read from the mutation and kept nowhere else. */
function NewKeyDialog({ created, onClose }: { created: CreatedKey; onClose: () => void }) {
  return (
    <Modal
      opened
      onClose={onClose}
      closeOnClickOutside={false}
      title={t('web.account.newKeyTitle')}
      closeButtonProps={{ 'aria-label': t('web.account.close') }}
    >
      <Stack>
        <Alert color="yellow" role="note">
          {t('web.account.keyOnce')}
        </Alert>
        <Text size="sm">{created.name}</Text>
        <Code block aria-label={t('web.account.newKeyValue')} style={{ wordBreak: 'break-all' }}>
          {created.key}
        </Code>
        <Group justify="flex-end">
          <CopyButton value={created.key}>
            {({ copied, copy }) => (
              <Button color={copied ? 'teal' : 'blue'} onClick={copy} aria-live="polite">
                {copied ? t('web.account.copied') : t('web.account.copy')}
              </Button>
            )}
          </CopyButton>
          <Button variant="default" onClick={onClose} data-autofocus>
            {t('web.account.done')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function CreateKeyForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const formRef = useRef<HTMLFormElement>(null);
  // `gcTime: 0` drops the mutation, and the key with it, as soon as the dialog resets it. The
  // answer is never put in the query cache.
  const create = useMutation({
    gcTime: 0,
    mutationFn: () =>
      api('POST', '/me/api-keys', {
        body: { name: name.trim(), currentPassword },
        schema: createdApiKeySchema,
      }),
  });
  const failure = create.error === null ? undefined : asApiError(create.error);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    const found: Partial<Record<CreateField, string>> = {};
    if (!keyNameSchema.safeParse(name.trim()).success) {
      found.name = t('web.account.createNameRequired');
    }
    if (currentPassword === '') found.currentPassword = t('web.account.createPasswordRequired');
    setErrors(found);
    if (Object.keys(found).length > 0) {
      create.reset();
      focusField(formRef.current, found.name === undefined ? 'currentPassword' : 'name');
      return;
    }
    try {
      await create.mutateAsync();
    } catch (caught) {
      const error = asApiError(caught);
      const byField = error.status === 400 ? error.fieldErrors() : {};
      const next: Partial<Record<CreateField, string>> = {};
      if (byField['name'] !== undefined) next.name = byField['name'];
      if (byField['currentPassword'] !== undefined)
        next.currentPassword = byField['currentPassword'];
      setErrors(next);
      if (Object.keys(next).length > 0) {
        create.reset();
        focusField(formRef.current, next.name === undefined ? 'currentPassword' : 'name');
      }
      return;
    }
    // The password is not kept once it has done its work.
    setErrors({});
    setCurrentPassword('');
    setName('');
    onCreated();
  }

  function closeDialog() {
    create.reset();
  }

  return (
    <>
      <Title order={3} size="h4" mb="xs">
        {t('web.account.createHeading')}
      </Title>
      <form ref={formRef} noValidate onSubmit={(event) => void submit(event)}>
        <Stack>
          {failure === undefined ? null : <ActionError error={failure} />}
          <Group align="flex-start" gap="md">
            <TextInput
              name="name"
              label={t('web.account.createName')}
              description={t('web.account.createNameHint')}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
              }}
              autoComplete="off"
              error={errors.name}
              aria-invalid={errors.name === undefined ? undefined : true}
              required
              withAsterisk={false}
              maw={340}
              style={{ flex: '1 1 240px' }}
            />
            <PasswordInput
              name="currentPassword"
              label={t('web.account.createPassword')}
              description={t('web.account.createPasswordHint')}
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.currentTarget.value);
              }}
              autoComplete="current-password"
              error={errors.currentPassword}
              aria-invalid={errors.currentPassword === undefined ? undefined : true}
              required
              withAsterisk={false}
              maw={340}
              style={{ flex: '1 1 240px' }}
            />
          </Group>
          <Group>
            <Button type="submit" loading={create.isPending} aria-busy={create.isPending}>
              {t('web.account.createSubmit')}
            </Button>
          </Group>
        </Stack>
      </form>
      {create.isSuccess ? <NewKeyDialog created={create.data} onClose={closeDialog} /> : null}
    </>
  );
}

function RevokeDialog({
  apiKey,
  onDone,
  onClose,
}: {
  apiKey: ApiKey;
  onDone: () => void;
  onClose: () => void;
}) {
  const revoke = useMutation({
    mutationFn: () => api('DELETE', `/me/api-keys/${apiKey.id}`),
    onSuccess: onDone,
  });
  const failure = revoke.error === null ? undefined : asApiError(revoke.error);
  return (
    <Modal
      opened
      onClose={onClose}
      title={t('web.account.revokeTitle', { name: apiKey.name })}
      closeButtonProps={{ 'aria-label': t('web.account.close') }}
    >
      <Stack>
        {failure === undefined ? null : <ActionError error={failure} />}
        <Text size="sm">{t('web.account.revokeText')}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('web.account.cancel')}
          </Button>
          <Button
            color="red"
            loading={revoke.isPending}
            aria-busy={revoke.isPending}
            onClick={() => {
              revoke.mutate();
            }}
          >
            {t('web.account.revokeSubmit')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function KeysSkeleton() {
  return (
    <Stack gap="xs" aria-busy="true" aria-label={t('web.loading')} role="status">
      <Skeleton height={14} width="70%" />
      <Skeleton height={14} width="55%" />
    </Stack>
  );
}

function KeysTable({ keys, onRevoke }: { keys: ApiKey[]; onRevoke: (key: ApiKey) => void }) {
  const formatDateTime = useFormatDateTime();
  const formatDate = useFormatDate();
  return (
    <Table.ScrollContainer minWidth={560}>
      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">{t('web.account.keyName')}</Table.Th>
            <Table.Th scope="col">{t('web.account.keyPrefix')}</Table.Th>
            <Table.Th scope="col">{t('web.account.keyCreated')}</Table.Th>
            <Table.Th scope="col">{t('web.account.keyLastUsed')}</Table.Th>
            <Table.Th scope="col">
              <VisuallyHidden>{t('web.account.keyActions')}</VisuallyHidden>
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {keys.map((key) => (
            <Table.Tr key={key.id}>
              <Table.Td>
                <Text span c={key.revokedAt === null ? undefined : 'dimmed'}>
                  {key.name}
                </Text>
              </Table.Td>
              <Table.Td>
                <Code>
                  {key.prefix}
                  {t('web.account.prefixMore')}
                </Code>
              </Table.Td>
              <Table.Td>{formatDateTime(key.createdAt)}</Table.Td>
              <Table.Td>
                {key.lastUsedAt === null ? (
                  <Text span c="dimmed">
                    {t('web.account.never')}
                  </Text>
                ) : (
                  formatDateTime(key.lastUsedAt)
                )}
              </Table.Td>
              <Table.Td>
                {key.revokedAt === null ? (
                  <Button
                    variant="outline"
                    color="red"
                    size="xs"
                    aria-label={t('web.account.revokeFor', { name: key.name })}
                    onClick={() => {
                      onRevoke(key);
                    }}
                  >
                    {t('web.account.revoke')}
                  </Button>
                ) : (
                  <Badge variant="light" color="gray">
                    {t('web.account.revokedOn', { date: formatDate(key.revokedAt) })}
                  </Badge>
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function KeysPanel() {
  const queryClient = useQueryClient();
  const keys = useApiKeys();
  const [revoking, setRevoking] = useState<ApiKey | undefined>();
  const [done, setDone] = useState<string | undefined>();

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
  }

  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="account-keys">
      <Title order={2} size="h3" id="account-keys" mb="xs">
        {t('web.account.keysHeading')}
      </Title>
      <Text size="sm" c="dimmed" mb="md">
        {t('web.account.keysIntroBefore')} <Code>{t('web.account.keysHeader')}</Code>{' '}
        {t('web.account.keysIntroMiddle')} <Code>{t('web.account.keysPath')}</Code>
        {t('web.account.keysIntroAfter')}
      </Text>
      {done === undefined ? null : (
        <Alert color="green" role="status" mb="md">
          {done}
        </Alert>
      )}
      {keys.isPending ? <KeysSkeleton /> : null}
      {keys.isError ? (
        <Alert color="red" role="alert" mb="md">
          {t('web.account.keysLoadFailed')}
        </Alert>
      ) : null}
      {keys.isSuccess && keys.data.items.length === 0 ? (
        <Text size="sm" c="dimmed" mb="md">
          {t('web.account.keysEmpty')}
        </Text>
      ) : null}
      {keys.isSuccess && keys.data.items.length > 0 ? (
        <KeysTable
          keys={keys.data.items}
          onRevoke={(key) => {
            setDone(undefined);
            setRevoking(key);
          }}
        />
      ) : null}
      <CreateKeyForm
        onCreated={() => {
          setDone(undefined);
          refresh();
        }}
      />
      {revoking === undefined ? null : (
        <RevokeDialog
          apiKey={revoking}
          onClose={() => {
            setRevoking(undefined);
          }}
          onDone={() => {
            setRevoking(undefined);
            setDone(t('web.account.revokeDone', { name: revoking.name }));
            refresh();
          }}
        />
      )}
    </Paper>
  );
}

/** The Account screen: change the own password, and list, create and revoke API keys. */
export function AccountPage() {
  usePageTitle(t('web.account.title'));
  return (
    <>
      <PageHeading>{t('web.account.title')}</PageHeading>
      <Stack maw={900}>
        <PasswordPanel />
        <KeysPanel />
      </Stack>
    </>
  );
}
