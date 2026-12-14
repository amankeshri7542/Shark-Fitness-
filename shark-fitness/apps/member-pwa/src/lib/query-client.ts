import { QueryClient, onlineManager } from '@tanstack/react-query';
import { ApiError } from './api';

// K-55: TanStack Query v5 assumes it is online until an 'offline' event
// arrives. A member app opened with no network would then let its queries
// fail (and its writes error) instead of pausing, and, as no 'online' change
// is seen when the line comes back, nothing resumes. Start from what the
// browser says, as the console does (apps/admin-web/src/main.tsx), so an
// offline start behaves like going offline mid-session: queries pause on the
// saved snapshot and resume on reconnect.
if (typeof navigator !== 'undefined') onlineManager.setOnline(navigator.onLine);

/** The app's one query cache. A module rather than a value created in
 *  main.tsx so the session code can clear it on sign-out and seed it from
 *  the persisted copy on an offline start. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status < 500) return false;
        return failureCount < 2;
      },
    },
  },
});
