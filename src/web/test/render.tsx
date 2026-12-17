import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import type { ReactElement } from 'react';
import { cssVariablesResolver, theme } from '../theme.js';

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

export type Handler = Response | ((call: Call) => Response | Promise<Response>);

export function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function problem(
  status: number,
  slug: string,
  title: string,
  extra: Record<string, unknown> = {},
) {
  return json(
    status,
    {
      type: `urn:shortforge:problem:${slug}`,
      title,
      status,
      detail: `${title}.`,
      requestId: 'req-1',
      ...extra,
    },
    { 'Content-Type': 'application/problem+json' },
  );
}

export const noContent = () => new Response(null, { status: 204 });

export const alice = {
  id: '3f0c7d3e-5b0a-4a52-9a41-0e6a3f6e8a11',
  username: 'alice',
  createdAt: '2026-11-01T10:00:00.000Z',
  lastLoginAt: null,
};

export const site = {
  siteName: 'My links',
  publicUrl: 'http://localhost:3000',
  publicStats: false,
  siteTimezone: 'Europe/Berlin',
};

/**
 * Replaces `fetch`: each key is `METHOD /path` (relative to `/api/v1`). An unlisted call fails the
 * test. Returns the list of calls made so far.
 */
export function mockApi(routes: Record<string, Handler>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        path: input.replace('/api/v1', ''),
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const handler = routes[`${call.method} ${call.path}`];
      if (handler === undefined) throw new Error(`Unexpected call: ${call.method} ${call.path}`);
      const response = typeof handler === 'function' ? await handler(call) : handler;
      return response.clone();
    }),
  );
  return calls;
}

/** Shows the current location, so that a test can read where the app navigated. */
export function LocationProbe() {
  const { pathname, search, state } = useLocation() as {
    pathname: string;
    search: string;
    state: unknown;
  };
  return (
    <span data-testid="location" data-state={JSON.stringify(state)}>
      {pathname}
      {search}
    </span>
  );
}

/** Renders with Mantine (no transitions, no portals), a memory router and a fresh query client. */
export function renderWithProviders(
  ui: ReactElement,
  route: string | { pathname: string; state: unknown } = '/',
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} env="test">
      <Notifications position="top-right" />
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}>
          {ui}
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { ...result, queryClient };
}
