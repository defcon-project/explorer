import { QueryClient } from '@tanstack/react-query';

// Polling interval of the visible page when the realtime connection is down; over the connection
// only the mempool page asks this often (AutoRefreshContext has a rarer safety refresh).
export const AUTO_REFRESH_MS = 15_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 45_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
      // Keep showing the previous page's data while a changed queryKey
      // (pagination, filters) refetches, instead of flashing a loading state.
      placeholderData: (previousData: unknown) => previousData,
    },
  },
});
