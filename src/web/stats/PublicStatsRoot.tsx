import { Container, Text, Title } from '@mantine/core';
import { useEffect } from 'react';
import { BrowserRouter } from 'react-router';
import { t } from '../../shared/strings.js';

/** The keyword of a `/{keyword}+` path, or undefined for any other path. */
export function keywordOfPath(pathname: string): string | undefined {
  return /^\/([A-Za-z0-9_-]{1,100})(?:\+|%2B)\/?$/i.exec(pathname)?.[1];
}

/** The public statistics page. Until its screen is built, a heading shows that the route loads. */
function PublicStatsPage() {
  const keyword = keywordOfPath(window.location.pathname);
  useEffect(() => {
    document.title = t('web.stats.publicPage');
  }, []);
  return (
    <Container size="md" py="xl">
      <Title order={1}>{t('web.stats.publicPage')}</Title>
      {keyword === undefined ? null : <Text c="dimmed">{keyword}</Text>}
    </Container>
  );
}

/** The root of a path outside `/admin`: no shell and no session, its router has no basename. */
export default function PublicStatsRoot() {
  return (
    <BrowserRouter>
      <PublicStatsPage />
    </BrowserRouter>
  );
}
