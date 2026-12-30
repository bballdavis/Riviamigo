import {
  MutationCache,
  QueryClient,
  QueryCache,
  dehydrate,
  hydrate,
  type DehydratedState,
  type Mutation,
  type Query,
  type QueryKey,
} from '@tanstack/react-query';
import { clientLog, reportClientError } from '@riviamigo/ui/lib/clientDiagnostics';
import { useAuth, useServerReachability } from '@riviamigo/hooks';

const QUERY_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PERSISTED_CACHE_BYTES = 1_500_000;
const QUERY_CACHE_SAVE_DELAY_MS = 750;
const PERSISTED_QUERY_ROOTS = new Set([
  // Account context the shell needs to render saved data offline.
  'me',
  'theme-preferences',
  'app-timezone',
  'unit-preferences',
  'sidebar-page-order',
  // History and dashboard data.
  'vehicles',
  'stats',
  'battery',
  'charging',
  'efficiency',
  'trips',
  'dashboards',
]);
const DASHBOARD_CHANNEL = 'riviamigo-dashboards';


interface PersistedQueryCache {
  timestamp: number;
  userId: string;
  state: DehydratedState;
}

/** Returns a per-user localStorage key so User A's cache never loads for User B. */
function cacheKey(userId: string) {
  return `rm-query-cache-v2-${userId}`;
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      reportClientError(error, {
        event: 'query.failed',
        area: 'query',
        operation: queryOperation(query.queryKey),
        severity: 'warn',
      });
    },
  }),
  mutationCache: new MutationCache({
    onSuccess: (_data, _variables, _context, mutation) => {
      if (mutation.meta?.dashboardsChanged === true) announceDashboardChange();
      clientLog.debug('mutation', 'succeeded', { operation: mutationOperation(mutation) });
    },
    onError: (error, _variables, _context, mutation) => {
      reportClientError(error, {
        event: 'mutation.failed',
        area: 'mutation',
        operation: mutationOperation(mutation),
        severity: 'warn',
      });
    },
  }),
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        const e = error as { status?: unknown; code?: unknown } | null;
        if (!e) return failureCount < 2;
        const status = Number(e.status);
        // Never retry auth failures — the user is logged out.
        if (status === 401 || status === 403 || e.code === 'AUTH_EXPIRED') return false;
        // Retrying throttled requests causes request storms and more throttling.
        if (status === 429) return false;
        return failureCount < 2;
      },
      staleTime: 30 * 1000,
      gcTime: 24 * 60 * 60 * 1000,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
      refetchOnMount: true,
    },
  },
});

installQueryCachePersistence(queryClient);
installSessionClearedHandler(queryClient);

/** Call this after the user's identity is known (post-login or post-refresh). */
export function hydrateQueryCacheForUser(userId: string) {
  if (typeof window === 'undefined') return;
  openDashboardChannel(userId);
  try {
    if (!window.localStorage.getItem(cacheKey(userId))) return;
    const persisted = readPersistedCache(userId);
    if (!persisted) {
      window.localStorage.removeItem(cacheKey(userId));
      return;
    }
    hydrate(queryClient, withUncheckedDashboards(persisted.state));
    clientLog.debug('query', 'cache restored from storage', {
      count: persisted.state.queries.length,
      age_ms: Date.now() - persisted.timestamp,
    });
  } catch {
    if (typeof window !== 'undefined') window.localStorage.removeItem(cacheKey(userId));
  }
}

function readPersistedCache(userId: string): PersistedQueryCache | null {
  const raw = window.localStorage.getItem(cacheKey(userId));
  if (!raw) return null;
  const persisted = JSON.parse(raw) as PersistedQueryCache;
  if (
    !persisted?.timestamp ||
    persisted.userId !== userId ||
    Date.now() - persisted.timestamp > QUERY_CACHE_MAX_AGE_MS
  ) {
    return null;
  }
  return persisted;
}

/**
 * Another tab may have saved a newer layout than the one stored here, so a
 * dashboard read from storage shows at once but is checked with the server the
 * first time it is used. Dashboards this page load already fetched are newer
 * than the stored ones, so `hydrate` leaves them and their freshness alone.
 */
function withUncheckedDashboards(state: DehydratedState): DehydratedState {
  return {
    ...state,
    queries: state.queries.map((query) => (
      isDashboardQueryKey(query.queryKey)
        ? { ...query, state: { ...query.state, isInvalidated: true } }
        : query
    )),
  };
}

/**
 * All tabs share one stored cache and each writes its whole copy, so a tab
 * keeps any dashboard another tab stored more recently. The page load check
 * alone is not enough: offline browsing has only the stored copy to show.
 */
function keepNewerStoredDashboards(state: DehydratedState, userId: string): DehydratedState {
  let stored: PersistedQueryCache | null = null;
  try {
    stored = readPersistedCache(userId);
  } catch {
    // An unreadable copy has nothing to keep.
  }
  if (!stored) return state;
  const storedByHash = new Map(stored.state.queries.map((query) => [query.queryHash, query]));
  return {
    ...state,
    queries: state.queries.map((query) => {
      if (!isDashboardQueryKey(query.queryKey)) return query;
      const other = storedByHash.get(query.queryHash);
      return other && other.state.dataUpdatedAt > query.state.dataUpdatedAt ? other : query;
    }),
  };
}

/**
 * Whether this device holds a fresh saved cache for the user, so the app can
 * offer read-only browsing while the server is unreachable.
 */
export function hasUsableQueryCacheForUser(userId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (readPersistedCache(userId)?.state.queries.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** When the saved cache for this user stops being usable, or null if there is none. */
export function persistedQueryCacheExpiresAt(userId: string): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const persisted = readPersistedCache(userId);
    return persisted ? persisted.timestamp + QUERY_CACHE_MAX_AGE_MS : null;
  } catch {
    return null;
  }
}

/** Call this on logout to wipe the persisted cache. */
export function clearQueryCacheForUser(userId: string) {
  if (typeof window === 'undefined') return;
  closeDashboardChannel();
  window.localStorage.removeItem(cacheKey(userId));
  queryClient.clear();
}

function installSessionClearedHandler(client: QueryClient) {
  if (typeof window === 'undefined') return;
  window.addEventListener('riviamigo:session-cleared', () => {
    closeDashboardChannel();
    client.cancelQueries();
    client.clear();
  });
}

/** The signed-in account of this tab, or null while signed out or browsing offline. */
function liveUserId(): string | null {
  const auth = useAuth.getState();
  return auth.isAuthenticated && auth.accessToken && !auth.offlineUserId ? auth.userId : null;
}

let dashboardChannel: { userId: string; channel: BroadcastChannel } | null = null;

/**
 * Listens for the user's other open tabs saying that a dashboard changed, and
 * asks the server for the new one. A message holds only the account id, never a
 * layout. Only a mutation in a tab announces, so a refetch cannot echo back.
 * Without BroadcastChannel, tabs catch up on their next page load.
 */
function openDashboardChannel(userId: string) {
  if (dashboardChannel?.userId === userId) return;
  closeDashboardChannel();
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(DASHBOARD_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const sender = (event.data as { userId?: unknown } | null)?.userId;
      if (sender !== userId || liveUserId() !== userId) return;
      void queryClient.invalidateQueries({ predicate: (query) => isDashboardQueryKey(query.queryKey) });
    };
    dashboardChannel = { userId, channel };
  } catch {
    // Blocked by the browser: the page load check still applies.
  }
}

function closeDashboardChannel() {
  dashboardChannel?.channel.close();
  dashboardChannel = null;
}

function announceDashboardChange() {
  if (!dashboardChannel || liveUserId() !== dashboardChannel.userId) return;
  try {
    dashboardChannel.channel.postMessage({ userId: dashboardChannel.userId });
  } catch {
    // The save itself worked; other tabs catch up on their next page load.
  }
}

function installQueryCachePersistence(client: QueryClient) {
  if (typeof window === 'undefined') return;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let idleHandle: number | undefined;

  const save = () => {
    saveTimer = undefined;
    idleHandle = undefined;
    // Save only what this tab fetched under a live session, keyed by the
    // in-memory account. Offline browsing and outages fetch nothing new, so
    // saving then would only push the saved data's 24-hour expiry further
    // out; and another tab's sign-in can rewrite the persisted account id.
    const userId = liveUserId();
    if (!userId) return;
    if (!useServerReachability.getState().reachable) return;

    try {
      const state = keepNewerStoredDashboards(dehydrateForStorage(client), userId);
      const serialized = JSON.stringify({ timestamp: Date.now(), userId, state } satisfies PersistedQueryCache);
      if (new TextEncoder().encode(serialized).byteLength > MAX_PERSISTED_CACHE_BYTES) {
        window.localStorage.removeItem(cacheKey(userId));
        return;
      }
      window.localStorage.setItem(cacheKey(userId), serialized);
    } catch {
      // localStorage can be unavailable or full; in-memory cache is still useful.
    }
  };

  client.getQueryCache().subscribe(() => {
    if (saveTimer) clearTimeout(saveTimer);
    if (idleHandle !== undefined && 'cancelIdleCallback' in window) {
      (window as Window & { cancelIdleCallback?: (handle: number) => void }).cancelIdleCallback?.(idleHandle);
      idleHandle = undefined;
    }
    saveTimer = setTimeout(() => {
      const requestIdleCallback = (window as Window & {
        requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (requestIdleCallback) {
        idleHandle = requestIdleCallback(save, { timeout: 2_000 });
      } else {
        save();
      }
    }, QUERY_CACHE_SAVE_DELAY_MS);
  });

  window.addEventListener('beforeunload', save);
}

function dehydrateForStorage(client: QueryClient): DehydratedState {
  const state = dehydrate(client, { shouldDehydrateQuery });
  return {
    ...state,
    queries: state.queries.map((query) => (
      query.state.status === 'error'
        ? {
            ...query,
            state: { ...query.state, status: 'success', error: null, fetchFailureCount: 0, fetchFailureReason: null },
          }
        : query
    )),
  };
}

/**
 * Every page load checks its dashboards, so a check that fails must not cost
 * offline browsing the last good copy. One the server refused is let go.
 */
function isDashboardWithFailedCheck(query: Query) {
  if (query.state.status !== 'error' || query.state.data === undefined || !isDashboardQueryKey(query.queryKey)) return false;
  const status = Number((query.state.error as { status?: unknown } | null)?.status);
  return status !== 403 && status !== 404;
}

function shouldDehydrateQuery(query: Query) {
  return (query.state.status === 'success' || isDashboardWithFailedCheck(query))
    && isPersistedQueryKey(query.queryKey)
    && (query.meta as { persist?: unknown } | undefined)?.persist !== false;
}

function isPersistedQueryKey(queryKey: QueryKey) {
  const root = queryKey[0];
  return typeof root === 'string' && PERSISTED_QUERY_ROOTS.has(root);
}

function isDashboardQueryKey(queryKey: QueryKey) {
  return queryKey[0] === 'dashboards';
}

function queryOperation(queryKey: QueryKey): string {
  const root = queryKey[0];
  return typeof root === 'string' ? root : 'unknown-query';
}

function mutationOperation(mutation: Mutation<unknown, unknown, unknown, unknown>): string {
  const root = mutation.options.mutationKey?.[0];
  return typeof root === 'string' ? root : 'unknown-mutation';
}
