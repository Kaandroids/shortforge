import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import { setOnUnauthenticated } from '../api/client.js';
import { queryKeys } from '../api/queries.js';
import { NotFound } from './NotFound.js';
import { PublicLayout } from './PublicLayout.js';
import { RequireSession } from './RequireSession.js';
import { Shell } from './Shell.js';
import { safeNext, type LoginState } from './next.js';
import { screens as registry, type ScreenDef } from './screens.js';

/**
 * Sends the browser to the login route when the API answers 401, with the requested route kept in
 * `next`. Navigation goes through the router only.
 */
function UnauthenticatedHandler() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname, search } = location;

  // A layout effect: it is set before any query of the children starts in an ordinary effect.
  useLayoutEffect(() => {
    setOnUnauthenticated(() => {
      // The sign-in and setup forms handle their own 401; a late answer there is not a lost session.
      if (pathname === '/login' || pathname === '/setup') return;
      const hadSession = queryClient.getQueryData(queryKeys.me) !== undefined;
      // The query is written again so that `/` and `:` in a pre-filled address are percent-encoded
      // and `safeNext` (which refuses a literal `//`) keeps the page.
      const query = new URLSearchParams(search).toString();
      const next = safeNext(query === '' ? pathname : `${pathname}?${query}`);
      const state: LoginState = hadSession ? { notice: 'sessionEnded' } : {};
      void navigate(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`, {
        replace: true,
        state,
      });
    });
    return () => {
      setOnUnauthenticated(undefined);
    };
  }, [navigate, queryClient, pathname, search]);
  return null;
}

/** The routes of the screen registry: public screens without the layout, the others in the shell. */
export function AppRoutes({ screens = registry }: { screens?: readonly ScreenDef[] }) {
  const route = (def: ScreenDef) => <Route key={def.path} path={def.path} element={def.element} />;
  return (
    <>
      <UnauthenticatedHandler />
      <Routes>
        <Route element={<PublicLayout />}>
          {screens.filter((def) => def.layout === 'public').map(route)}
        </Route>
        <Route
          element={
            <RequireSession>
              <Shell screens={screens} />
            </RequireSession>
          }
        >
          {screens.filter((def) => def.layout === 'shell').map(route)}
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </>
  );
}
