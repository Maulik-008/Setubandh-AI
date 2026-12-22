import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppTheme } from '@setubandh/ui';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { AdminSessionProvider } from '../auth/AdminSession';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (count, error) =>
          !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
    },
  });
}

/** Theme, server state and the admin session, for the app and for tests. */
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
        <AdminSessionProvider>{children}</AdminSessionProvider>
      </QueryClientProvider>
    </AppTheme>
  );
}
