import { Title } from '@mantine/core';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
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
 * The one `h1` of a screen. After a navigation to the screen inside the app, focus moves to it; on
 * the first load it does not, so that the skip link stays the first stop of the keyboard. A change
 * of the query string on the same screen (a search, a sort) leaves focus where it is.
 */
export function PageHeading({
  children,
  headingRef,
}: {
  children: ReactNode;
  /** For a screen that moves focus to its heading itself, for example after a deletion. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
}) {
  const own = useRef<HTMLHeadingElement>(null);
  const ref = headingRef ?? own;
  const { key, pathname } = useLocation();
  useEffect(() => {
    if (key !== 'default') ref.current?.focus();
    // Only a new path moves focus, not a re-render or a new query of the same screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, ref]);
  return (
    <Title order={1} ref={ref} tabIndex={-1} mb="sm">
      {children}
    </Title>
  );
}
