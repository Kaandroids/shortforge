import {
  Alert,
  Anchor,
  Box,
  Button,
  Group,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { siteNameSchema, siteSchema, type About, type Component } from '../../shared/site.js';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { queryKeys, useAbout, useSiteName } from '../api/queries.js';
import { PageHeading, usePageTitle } from '../app/Page.js';

/** The About screen: version and credit, the site name, and the third-party list. */
export function AboutPage() {
  usePageTitle(t('web.about.title'));
  const about = useAbout();

  return (
    <>
      <PageHeading>{t('web.about.title')}</PageHeading>
      {about.isPending ? (
        <Stack align="center" gap="xs" mt="xl">
          <Loader role="status" aria-label={t('web.loading')} />
          <Text size="sm" c="dimmed">
            {t('web.loadingText')}
          </Text>
        </Stack>
      ) : about.isError ? (
        <Alert color="red" role="alert">
          {t('web.about.loadFailed')}
        </Alert>
      ) : (
        <Stack maw={900}>
          <ProductPanel about={about.data} />
          <SiteNamePanel />
          <GeolocationPanel component={about.data.components.find((c) => c.date !== undefined)} />
          <ThirdPartyPanel components={about.data.components} />
        </Stack>
      )}
    </>
  );
}

function ProductPanel({ about }: { about: About }) {
  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="about-product">
      <Title order={2} size="h3" id="about-product" mb="xs">
        {t('web.about.product')}
      </Title>
      <Box
        component="dl"
        m={0}
        mb="sm"
        fz="sm"
        style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 16px' }}
      >
        <Text component="dt" fw={600}>
          {t('web.about.version')}
        </Text>
        <Text component="dd" m={0}>
          {about.version}
        </Text>
        <Text component="dt" fw={600}>
          {t('web.about.licence')}
        </Text>
        <Text component="dd" m={0}>
          {t('web.about.productLicence')}
        </Text>
      </Box>
      <Text size="sm" mb="xs">
        {t('web.about.creditBefore')}
        <Anchor href={about.yourls.url}>{about.yourls.name}</Anchor>
        {t('web.about.creditAfter', { name: about.yourls.name, licence: about.yourls.licence })}
      </Text>
      <Text size="sm" c="dimmed">
        {t('web.about.privacy')}
      </Text>
    </Paper>
  );
}

function SiteNamePanel() {
  const current = useSiteName();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<ApiError>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setFailure(undefined);
    if (!siteNameSchema.safeParse(value).success) {
      setError(t('site.nameInvalid'));
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      const site = await api('PATCH', '/site', { body: { siteName: value }, schema: siteSchema });
      // The header and the page titles show the new name at once.
      queryClient.setQueryData(queryKeys.site, site);
      setValue(site.siteName);
      setSaved(true);
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      const message = caught.status === 400 ? caught.fieldErrors()['siteName'] : undefined;
      if (message === undefined) setFailure(caught);
      else setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="about-site-name">
      <Title order={2} size="h3" id="about-site-name" mb="xs">
        {t('web.about.siteName')}
      </Title>
      {saved ? (
        <Alert color="green" role="status" mb="md">
          {t('web.about.saved')}
        </Alert>
      ) : null}
      {failure === undefined ? null : (
        <Alert color="red" role="alert" mb="md">
          {failure.title}
        </Alert>
      )}
      <form onSubmit={(event) => void submit(event)} noValidate>
        <Group align="flex-start" gap="md">
          <TextInput
            name="siteName"
            value={value}
            onChange={(event) => {
              setValue(event.currentTarget.value);
              setSaved(false);
            }}
            label={t('web.about.siteName')}
            description={t('web.about.siteNameHint')}
            autoComplete="off"
            required
            error={error}
            style={{ flex: '0 1 340px' }}
          />
          <Button type="submit" loading={busy} mt={46}>
            {t('web.about.save')}
          </Button>
        </Group>
      </form>
    </Paper>
  );
}

const LICENCE_TEXT_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** `2026-12` as "December 2026". */
function releaseMonth(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The country database: its release month and the attribution its licence asks for. */
function GeolocationPanel({ component }: { component: Component | undefined }) {
  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="about-geo">
      <Title order={2} size="h3" id="about-geo" mb="xs">
        {t('web.about.geoTitle')}
      </Title>
      {component?.date === undefined ? (
        <Text size="sm" c="dimmed">
          {t('web.about.geoMissing')}
        </Text>
      ) : (
        <>
          <Box
            component="dl"
            m={0}
            mb="sm"
            fz="sm"
            style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 16px' }}
          >
            <Text component="dt" fw={600}>
              {t('web.about.geoDatabase')}
            </Text>
            <Text component="dd" m={0}>
              <Anchor href={component.url}>{t('web.about.geoDatabaseName')}</Anchor>
              {t('web.about.geoBy')}
            </Text>
            <Text component="dt" fw={600}>
              {t('web.about.geoLicence')}
            </Text>
            <Text component="dd" m={0}>
              <Anchor href={LICENCE_TEXT_URL}>{component.licence}</Anchor>
            </Text>
            <Text component="dt" fw={600}>
              {t('web.about.geoRelease')}
            </Text>
            <Text component="dd" m={0}>
              {releaseMonth(component.date)}
            </Text>
          </Box>
          <Text size="sm">{t('web.about.geo', { month: releaseMonth(component.date) })}</Text>
        </>
      )}
    </Paper>
  );
}

function ThirdPartyPanel({ components }: { components: About['components'] }) {
  return (
    <Paper withBorder p="lg" component="section" aria-labelledby="about-third-party">
      <Title order={2} size="h3" id="about-third-party" mb="xs">
        {t('web.about.thirdParty')}
      </Title>
      {components.length === 0 ? (
        <Text size="sm" c="dimmed">
          {t('web.about.thirdPartyEmpty')}
        </Text>
      ) : (
        <>
          <Text size="sm" c="dimmed" mb="xs">
            {t('web.about.thirdPartyHint')}
          </Text>
          <Box
            role="region"
            tabIndex={0}
            aria-label={t('web.about.thirdPartyScroll')}
            mah={260}
            style={{ overflow: 'auto' }}
          >
            <Table fz="sm" stickyHeader>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{t('web.about.colName')}</Table.Th>
                  <Table.Th scope="col">{t('web.about.colVersion')}</Table.Th>
                  <Table.Th scope="col">{t('web.about.colLicence')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {components.map((component) => (
                  <Table.Tr key={`${component.name}@${component.version}`}>
                    <Table.Td>
                      <Anchor href={component.url}>{component.name}</Anchor>
                    </Table.Td>
                    <Table.Td>{component.version}</Table.Td>
                    <Table.Td>{component.licence}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Box>
        </>
      )}
    </Paper>
  );
}
