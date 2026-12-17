import { describe, expect, it } from 'vitest';
import { activeEntryPath, navEntries, screens, type ScreenDef } from './screens.js';

const element = <div />;

describe('the screen registry', () => {
  it('lists Links, Tools, Users, Account and About in the navigation and the public screens outside it', () => {
    expect(navEntries(screens)).toEqual([
      { path: '/', label: 'web.nav.links', order: 10 },
      { path: '/tools', label: 'web.nav.tools', order: 20 },
      { path: '/users', label: 'web.nav.users', order: 30 },
      { path: '/account', label: 'web.nav.account', order: 40 },
      { path: '/about', label: 'web.nav.about', order: 50 },
    ]);
    expect(screens.filter((def) => def.layout === 'public').map((def) => def.path)).toEqual([
      '/login',
      '/setup',
    ]);
  });

  it('builds the navigation in ascending order, whatever the order of the entries', () => {
    const defs: ScreenDef[] = [
      { path: '/b', element, layout: 'shell', nav: { label: 'web.nav.tools', order: 30 } },
      { path: '/a', element, layout: 'shell', nav: { label: 'web.nav.links', order: 5 } },
      { path: '/hidden', element, layout: 'shell' },
      { path: '/login', element, layout: 'public', nav: { label: 'web.nav.links', order: 1 } },
    ];
    expect(navEntries(defs).map((entry) => entry.path)).toEqual(['/a', '/b']);
  });
});

describe('activeEntryPath', () => {
  const defs: ScreenDef[] = [
    { path: '/', element, layout: 'shell', nav: { label: 'web.nav.links', order: 10 } },
    { path: '/links/:id', element, layout: 'shell', section: '/' },
    { path: '/new', element, layout: 'shell', section: '/' },
    { path: '/tools', element, layout: 'shell', nav: { label: 'web.nav.tools', order: 20 } },
    { path: '/login', element, layout: 'public' },
  ];

  it('gives the section of the screen that matches, or else its own path', () => {
    expect(activeEntryPath(defs, '/')).toBe('/');
    expect(activeEntryPath(defs, '/links/5')).toBe('/');
    expect(activeEntryPath(defs, '/new')).toBe('/');
    expect(activeEntryPath(defs, '/tools')).toBe('/tools');
  });

  it('gives nothing for a path no shell screen matches', () => {
    expect(activeEntryPath(defs, '/links')).toBeUndefined();
    expect(activeEntryPath(defs, '/nowhere')).toBeUndefined();
    expect(activeEntryPath(defs, '/login')).toBeUndefined();
  });
});
