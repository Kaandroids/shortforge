import type { ReactElement } from 'react';
import { matchPath } from 'react-router';
import type { StringKey } from '../../shared/strings.js';
import { AccountPage } from '../accounts/AccountPage.js';
import { LoginPage } from '../accounts/LoginPage.js';
import { LinkDetailPage } from '../links/LinkDetailPage.js';
import { LinksPage } from '../links/LinksPage.js';
import { QuickShortenPage } from '../links/QuickShortenPage.js';
import { ToolsPage } from '../links/ToolsPage.js';
import { AboutPage } from '../operations/AboutPage.js';
import { SetupPage } from '../operations/SetupPage.js';
import { UsersPage } from '../accounts/UsersPage.js';

/** One screen of the admin app. A module adds a screen by adding an entry to `screens`. */
export interface ScreenDef {
  /** Relative to the router's basename `/admin`. */
  path: string;
  element: ReactElement;
  /** `shell`: inside the layout, for a signed-in user. `public`: the centred card, no session. */
  layout: 'shell' | 'public';
  /** Present: the screen has a navigation entry, in ascending `order`. */
  nav?: { label: StringKey; order: number };
  /**
   * The path of the navigation entry that is active while this screen is shown, for a screen
   * that belongs under another entry (`/links/:id` under Links). Default: the screen's own path.
   */
  section?: string;
}

export const screens: ScreenDef[] = [
  {
    path: '/',
    element: <LinksPage />,
    layout: 'shell',
    nav: { label: 'web.nav.links', order: 10 },
  },
  { path: '/new', element: <QuickShortenPage />, layout: 'shell', section: '/' },
  {
    path: '/tools',
    element: <ToolsPage />,
    layout: 'shell',
    nav: { label: 'web.nav.tools', order: 20 },
  },
  {
    path: '/users',
    element: <UsersPage />,
    layout: 'shell',
    nav: { label: 'web.nav.users', order: 30 },
  },
  {
    path: '/account',
    element: <AccountPage />,
    layout: 'shell',
    nav: { label: 'web.nav.account', order: 40 },
  },
  {
    path: '/about',
    element: <AboutPage />,
    layout: 'shell',
    nav: { label: 'web.nav.about', order: 50 },
  },
  { path: '/links/:id', element: <LinkDetailPage />, layout: 'shell', section: '/' },
  { path: '/login', element: <LoginPage />, layout: 'public' },
  { path: '/setup', element: <SetupPage />, layout: 'public' },
];

export interface NavEntry {
  path: string;
  label: StringKey;
  order: number;
}

/** The navigation entries of the screens, in order. */
export function navEntries(defs: readonly ScreenDef[]): NavEntry[] {
  return defs
    .flatMap((def) => (def.layout === 'shell' && def.nav ? [{ path: def.path, ...def.nav }] : []))
    .sort((a, b) => a.order - b.order);
}

/**
 * The path of the navigation entry that is active at `pathname`: the screen of the registry that
 * matches the path gives its `section`, or else its own path.
 */
export function activeEntryPath(defs: readonly ScreenDef[], pathname: string): string | undefined {
  for (const def of defs) {
    if (def.layout !== 'shell') continue;
    if (matchPath({ path: def.path, end: true }, pathname) !== null) return def.section ?? def.path;
  }
  return undefined;
}
