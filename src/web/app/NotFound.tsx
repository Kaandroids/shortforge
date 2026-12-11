import { Button, Text } from '@mantine/core';
import { Link } from 'react-router';
import { t } from '../../shared/strings.js';
import { PageHeading, usePageTitle } from './Page.js';

/** An unknown admin route, shown inside the shell. */
export function NotFound() {
  usePageTitle(t('page.notFound.title'));
  return (
    <>
      <PageHeading>{t('page.notFound.title')}</PageHeading>
      <Text c="dimmed" mb="md">
        {t('page.notFound.text')}
      </Text>
      <Button component={Link} to="/" variant="outline">
        {t('web.notFound.home')}
      </Button>
    </>
  );
}
