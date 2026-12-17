import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { cssVariablesResolver, theme } from './theme.js';

// Two roots, one build: a visitor of `/abc+` loads the statistics chunk, not the admin screens.
const AdminRoot = lazy(() => import('./app/AdminRoot.js'));
const PublicStatsRoot = lazy(() => import('./stats/PublicStatsRoot.js'));
const underAdmin = location.pathname === '/admin' || location.pathname.startsWith('/admin/');

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <MantineProvider
      theme={theme}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="auto"
    >
      <Notifications position="top-right" />
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={null}>{underAdmin ? <AdminRoot /> : <PublicStatsRoot />}</Suspense>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
