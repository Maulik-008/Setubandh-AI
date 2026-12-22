import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppTheme } from '@setubandh/ui';
import { useState, type ReactNode } from 'react';
import { retryDelay, shouldRetry } from '../api/retry';
import { SessionProvider } from '../auth/SessionProvider';
import '../i18n';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: shouldRetry,
        retryDelay,
      },
    },
  });
}

/** Theme, server state and session: everything a screen needs, for the app and for tests. */
export function AppProviders({
  children,
  queryClient,
}: {
  children: ReactNode;
  queryClient?: QueryClient;
}) {
  const [client] = useState(() => queryClient ?? createQueryClient());
  return (
    <AppTheme>
      <QueryClientProvider client={client}>
        <SessionProvider>{children}</SessionProvider>
      </QueryClientProvider>
    </AppTheme>
  );
}
