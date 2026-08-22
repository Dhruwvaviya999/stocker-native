/**
 * Test-only render helper.
 *
 * Screens depend on the same three providers the app root installs, so a test
 * that renders one has to supply them too. Centralising that here keeps every
 * spec rendering the component under the conditions it actually ships in.
 *
 * `render` is asynchronous in React Native Testing Library 14 — it drives a
 * concurrent React root — so this helper is too, and callers must await it.
 *
 * Not a spec file (`testMatch` only picks up `*.spec.ts[x]`), so Jest treats it
 * as an ordinary module.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions, type RenderResult } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ThemeProvider } from '@/lib/theme';

/**
 * Retries and caching are what make a UI test slow and flaky — a failed request
 * must surface immediately rather than being retried behind the assertion.
 *
 * `gcTime: 0` on BOTH caches matters for more than speed: React Query schedules
 * a real `setTimeout` to collect a finished entry, and the default five minutes
 * keeps the Jest worker alive long after the suite has finished.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
}

export interface RenderWithProvidersResult extends RenderResult {
  queryClient: QueryClient;
}

export async function renderWithProviders(
  ui: ReactElement,
  options: RenderOptions & { queryClient?: QueryClient } = {},
): Promise<RenderWithProvidersResult> {
  const { queryClient = createTestQueryClient(), ...renderOptions } = options;

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>{children}</ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    );
  }

  const result = await render(ui, { wrapper: Wrapper, ...renderOptions });
  return { ...result, queryClient };
}
