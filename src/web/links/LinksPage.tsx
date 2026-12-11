import { Text } from '@mantine/core';
import { t } from '../../shared/strings.js';
import { PageHeading, usePageTitle } from '../app/Page.js';

// A placeholder until the link screens exist.
export function LinksPage() {
  usePageTitle(t('web.nav.links'));
  return (
    <>
      <PageHeading>{t('web.nav.links')}</PageHeading>
      <Text c="dimmed">{t('web.links.placeholder')}</Text>
    </>
  );
}
