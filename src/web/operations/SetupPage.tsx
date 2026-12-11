import { Text } from '@mantine/core';
import { t } from '../../shared/strings.js';
import { PageHeading, usePageTitle } from '../app/Page.js';

// A placeholder until the first-run setup screen exists; it renders outside the shell.
export function SetupPage() {
  usePageTitle(t('web.setup.title'));
  return (
    <>
      <PageHeading>{t('web.setup.title')}</PageHeading>
      <Text c="dimmed">{t('web.setup.placeholder')}</Text>
    </>
  );
}
