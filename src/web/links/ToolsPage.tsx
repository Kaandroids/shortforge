import {
  Alert,
  Anchor,
  Button,
  Code,
  CopyButton,
  Group,
  Paper,
  Skeleton,
  Text,
  Title,
} from '@mantine/core';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link } from 'react-router';
import { t } from '../../shared/strings.js';
import { useSite } from '../api/queries.js';
import { PageHeading, usePageTitle } from '../app/Page.js';
import { bookmarkletCode } from './bookmarklet.js';

const TRY_IT = '/new?url=https%3A%2F%2Fexample.com%2F&title=Example%20Domain';

/**
 * The bookmarklet button. React 19 refuses a `javascript:` address in `href`, so the attribute is
 * set on the element after render. Selecting it inside the admin app does nothing harmful: the
 * page's content security policy has no `'unsafe-inline'`, so the browser blocks it, and the click
 * is cancelled here anyway; the hint says what to do instead.
 */
function BookmarkletButton({ code }: { code: string }) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    anchor.current?.setAttribute('href', code);
  }, [code]);

  function cancel(event: MouseEvent) {
    event.preventDefault();
    setHint(true);
  }

  return (
    <Group gap="sm" mb="xs">
      <Button
        component="a"
        ref={anchor}
        size="md"
        aria-describedby="bookmarklet-note"
        onClick={cancel}
      >
        {t('web.tools.button')}
      </Button>
      <Text size="sm" role="status">
        {hint ? t('web.tools.dragHint') : ''}
      </Text>
    </Group>
  );
}

function BookmarkletSection({ publicUrl }: { publicUrl: string }) {
  const code = bookmarkletCode(publicUrl);
  return (
    <Paper component="section" withBorder p="lg" mb="md" aria-labelledby="bookmarklet-heading">
      <Title order={2} size="h4" id="bookmarklet-heading" mb="xs">
        {t('web.tools.bookmarkletTitle')}
      </Title>
      <Text size="sm" mb="sm">
        {t('web.tools.bookmarkletIntro')}
      </Text>
      <BookmarkletButton code={code} />
      <Text size="xs" c="dimmed" id="bookmarklet-note" mb="sm">
        {t('web.tools.buttonNote')}
      </Text>
      <Text size="sm" mb="xs">
        {t('web.tools.cannotDrag')}
      </Text>
      <Code
        block
        mb="sm"
        tabIndex={0}
        role="group"
        aria-label={t('web.tools.codeLabel')}
        style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >
        {code}
      </Code>
      <Group gap="sm">
        <CopyButton value={code} timeout={2000}>
          {({ copied, copy }) => (
            <Button variant="default" size="compact-md" onClick={copy}>
              {copied ? t('web.tools.copiedCode') : t('web.tools.copyCode')}
            </Button>
          )}
        </CopyButton>
        <Anchor component={Link} to={TRY_IT} size="sm">
          {t('web.tools.tryIt')}
        </Anchor>
      </Group>
    </Paper>
  );
}

function TypingSection({ publicUrl }: { publicUrl: string }) {
  return (
    <Paper component="section" withBorder p="lg" aria-labelledby="typing-heading">
      <Title order={2} size="h4" id="typing-heading" mb="xs">
        {t('web.tools.typingTitle')}
      </Title>
      <Text size="sm" mb="xs">
        {t('web.tools.typingIntro')}
      </Text>
      <Code block mb="sm" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
        {t('web.tools.typingExample', { publicUrl })}
      </Code>
      <Text size="sm" c="dimmed">
        {t('web.tools.typingNote')}
      </Text>
    </Paper>
  );
}

/** The Tools page: the bookmarklet and the prefix-shortening hint, both built from `PUBLIC_URL`. */
export function ToolsPage() {
  usePageTitle(t('web.nav.tools'));
  const site = useSite();
  const publicUrl = site.data?.publicUrl;
  return (
    <>
      <PageHeading>{t('web.nav.tools')}</PageHeading>
      {publicUrl !== undefined ? (
        <>
          <BookmarkletSection publicUrl={publicUrl} />
          <TypingSection publicUrl={publicUrl} />
        </>
      ) : site.isError ? (
        <Alert color="red" role="alert">
          {t('web.tools.loadFailed')}
        </Alert>
      ) : (
        <Skeleton height={220} aria-busy="true" />
      )}
    </>
  );
}
