import { Title } from '@mantine/core';
import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { t } from '../../shared/strings.js';
import { useSiteName } from '../api/queries.js';

/** Sets the document title to "<screen> · <site name>". */
export function usePageTitle(screen: string): void {
  const siteName = useSiteName();
  const title = t('web.documentTitle', { screen, site: siteName });
  useEffect(() => {
    document.title = title;
  }, [title]);
}

/**
 * The one `h1` of a screen. After a navigation inside the app, focus moves to it; on the first
 * load it does not, so that the skip link stays the first stop of the keyboard.
 */
export function PageHeading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const { key } = useLocation();
  useEffect(() => {
    if (key !== 'default') ref.current?.focus();
    // Only a new location moves focus, not a re-render of the same screen.
  }, [key]);
  return (
    <Title order={1} ref={ref} tabIndex={-1} mb="sm">
      {children}
    </Title>
  );
}
