import { Text } from '@mantine/core';
import { t } from '../../shared/strings.js';
import { PageHeading, usePageTitle } from '../app/Page.js';

// A placeholder until the tools page exists.
export function ToolsPage() {
  usePageTitle(t('web.nav.tools'));
  return (
    <>
      <PageHeading>{t('web.nav.tools')}</PageHeading>
      <Text c="dimmed">{t('web.tools.placeholder')}</Text>
    </>
  );
}
