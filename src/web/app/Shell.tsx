import {
  Alert,
  AppShell,
  Avatar,
  Burger,
  Group,
  Menu,
  NavLink,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { t } from '../../shared/strings.js';
import { ApiError, api } from '../api/client.js';
import { useMe, useSiteName } from '../api/queries.js';
import type { LoginState } from './next.js';
import { activeEntryPath, navEntries, type NavEntry, type ScreenDef } from './screens.js';
import './shell.css';

const NAVBAR_ID = 'main-navigation';

function NavLinks({
  entries,
  active: activePath,
  orientation,
  onNavigate,
}: {
  entries: NavEntry[];
  /** The path of the active entry. */
  active: string | undefined;
  orientation: 'horizontal' | 'vertical';
  onNavigate?: () => void;
}) {
  const links = entries.map((entry) => {
    const active = entry.path === activePath;
    return (
      <NavLink
        key={entry.path}
        component={Link}
        to={entry.path}
        label={t(entry.label)}
        active={active}
        aria-current={active ? 'page' : undefined}
        onClick={onNavigate}
        w={orientation === 'horizontal' ? 'auto' : undefined}
      />
    );
  });
  return (
    <nav aria-label={t('web.nav.label')}>
      {orientation === 'horizontal' ? <Group gap={4}>{links}</Group> : links}
    </nav>
  );
}

function UserMenu({
  hasAccount,
  onFailed,
}: {
  hasAccount: boolean;
  onFailed: (failed: boolean) => void;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const name = me.data?.username ?? '';

  async function signOut() {
    onFailed(false);
    try {
      await api('DELETE', '/session', { on401: 'throw' });
    } catch (error) {
      // A 401 means the session had already ended: the result is the same.
      if (!(error instanceof ApiError && error.status === 401)) {
        onFailed(true);
        return;
      }
    }
    const state: LoginState = { notice: 'loggedOut' };
    void navigate('/login', { state });
  }

  return (
    <>
      <Menu position="bottom-end" withinPortal withInitialFocusPlaceholder={false}>
        <Menu.Target>
          <UnstyledButton className="user-menu-button">
            <Group gap="xs">
              <Avatar size={26} radius="xl" color="blue" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </Avatar>
              <Text size="sm" fw={500}>
                {name}
              </Text>
              <span className="chevron" aria-hidden="true" />
            </Group>
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>{t('web.menu.signedInAs', { name })}</Menu.Label>
          {hasAccount ? (
            <Menu.Item component={Link} to="/account">
              {t('web.menu.account')}
            </Menu.Item>
          ) : null}
          <Menu.Divider />
          <Menu.Item
            onClick={() => {
              void signOut();
            }}
          >
            {t('web.menu.signOut')}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </>
  );
}

/**
 * The layout of a signed-in screen: skip link, header with the site name, the navigation built
 * from the screen registry and the user menu, and the content area for the routed screen.
 */
export function Shell({ screens }: { screens: readonly ScreenDef[] }) {
  const siteName = useSiteName();
  const entries = navEntries(screens);
  const { pathname } = useLocation();
  const active = activeEntryPath(screens, pathname);
  const wide = useMediaQuery('(min-width: 48em)', true, { getInitialValueInEffect: false });
  const [opened, setOpened] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const main = useRef<HTMLElement>(null);

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{
        width: 240,
        breakpoint: 'sm',
        collapsed: { mobile: !opened, desktop: true },
      }}
      padding="md"
    >
      <a
        className="skip-link"
        href="#content"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        {t('web.skipLink')}
      </a>
      <AppShell.Header component="header">
        <Group h="100%" px="md" gap="sm" wrap="nowrap">
          {wide ? null : (
            <Burger
              opened={opened}
              onClick={() => {
                setOpened((value) => !value);
              }}
              size="sm"
              aria-expanded={opened}
              aria-controls={NAVBAR_ID}
              aria-label={opened ? t('web.nav.close') : t('web.nav.open')}
            />
          )}
          <Text component={Link} to="/" fw={700} fz={18} c="inherit" td="none" mr="md">
            {siteName}
          </Text>
          <div style={{ flex: 1 }}>
            {wide ? <NavLinks entries={entries} active={active} orientation="horizontal" /> : null}
          </div>
          <UserMenu
            hasAccount={entries.some((entry) => entry.path === '/account')}
            onFailed={setSignOutFailed}
          />
        </Group>
      </AppShell.Header>
      <AppShell.Navbar component="div" id={NAVBAR_ID} p="md">
        {!wide && opened ? (
          <NavLinks
            entries={entries}
            active={active}
            orientation="vertical"
            onNavigate={() => {
              setOpened(false);
            }}
          />
        ) : null}
      </AppShell.Navbar>
      <AppShell.Main component="main" id="content" ref={main} tabIndex={-1} className="content">
        {signOutFailed ? (
          <Alert color="red" role="alert" mb="md">
            {t('web.menu.signOutFailed')}
          </Alert>
        ) : null}
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}
