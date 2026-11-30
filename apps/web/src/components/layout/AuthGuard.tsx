import React, { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { api, useAuth, useServerReachability } from '@riviamigo/hooks';
import {
  queryClient,
  hydrateQueryCacheForUser,
  clearQueryCacheForUser,
  hasUsableQueryCacheForUser,
} from '../../queryClient';

/** Reconnect probe backoff while the server is unreachable. */
const RECONNECT_PROBE_DELAYS_MS = [5_000, 10_000, 20_000, 30_000, 60_000];
/** Event the offline banner dispatches for an immediate reconnect attempt. */
export const RETRY_CONNECTION_EVENT = 'riviamigo:retry-connection';


type LoginLocation = Pick<Location, 'pathname' | 'replace'>;
type LoginRedirectScheduler = (callback: () => void, delayMs: number) => unknown;

export function normalizeLoginRedirectTarget(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;

  try {
    const url = new URL(trimmed, 'https://riviamigo.local');
    if (url.origin !== 'https://riviamigo.local') return null;
    if (url.pathname === '/login') return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

function currentProtectedTarget(locationLike: Pick<Location, 'pathname'> & Partial<Pick<Location, 'search' | 'hash'>> | null) {
  if (!locationLike || locationLike.pathname === '/login') return null;
  return normalizeLoginRedirectTarget(`${locationLike.pathname}${locationLike.search ?? ''}${locationLike.hash ?? ''}`);
}

function buildLoginUrl(redirectTarget: string | null) {
  return redirectTarget ? `/login?redirect=${encodeURIComponent(redirectTarget)}` : '/login';
}

/** Decode the `sub` claim from a JWT without verifying the signature. */
function jwtUserId(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(atob(part)) as { sub?: string };
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

export function forceLoginRedirect(
  navigate: (options: { to: '/login' }) => void,
  locationLike: LoginLocation | null = typeof window !== 'undefined' ? window.location : null,
  scheduleRedirect: LoginRedirectScheduler | null =
    typeof window !== 'undefined' ? window.setTimeout.bind(window) : null,
) {
  const redirectTarget = currentProtectedTarget(
    locationLike && typeof window !== 'undefined' && locationLike === window.location
      ? window.location
      : (locationLike as (LoginLocation & Pick<Location, 'search' | 'hash'>) | null)
  );
  const loginUrl = buildLoginUrl(redirectTarget);

  try {
    if (redirectTarget) {
      navigate({ to: '/login', search: { redirect: redirectTarget } } as never);
    } else {
      navigate({ to: '/login' });
    }
  } catch {
    // Fall through to the hard redirect below if the router is already in a bad state.
  }

  if (!locationLike || !scheduleRedirect) return;
  if (
    typeof window !== 'undefined'
    && locationLike === window.location
    && typeof navigator !== 'undefined'
    && /\bjsdom\b/i.test(navigator.userAgent)
  ) {
    return;
  }
  scheduleRedirect(() => {
    if (locationLike.pathname !== '/login') {
      try {
        locationLike.replace(loginUrl);
      } catch {
        // jsdom and other non-browser runtimes may not implement real navigation.
      }
    }
  }, 0);
}

/**
 * Wraps a page component. On first load, attempts to rehydrate the session
 * from the HttpOnly refresh cookie before deciding whether to redirect.
 * This replaces the old approach of persisting the access token in localStorage.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const {
    isAuthenticated,
    isBootstrapping,
    accessToken,
    offlineUserId,
    resumeSessionOutcome,
    clearSession,
  } = useAuth();
  const serverReachable = useServerReachability((state) => state.reachable);
  const navigate = useNavigate();
  const hydratedForRef = useRef<string | null>(null);
  const bootstrapStartedRef = useRef(false);
  const loginRedirectStartedRef = useRef(false);
  const authExpiredRecoveryRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(false);

  const redirectToLogin = useCallback(() => {
    if (loginRedirectStartedRef.current) return;
    loginRedirectStartedRef.current = true;
    forceLoginRedirect(navigate);
  }, [navigate]);

  /**
   * Resume the session, falling back to read-only browsing of this device's
   * saved data when the server cannot be reached and a fresh cache exists.
   * The store applies the fallback atomically with the end of bootstrapping.
   */
  const resumeOrBrowseOffline = useCallback(
    () => resumeSessionOutcome({ allowOffline: hasUsableQueryCacheForUser }),
    [resumeSessionOutcome]
  );

  // On mount, bootstrap the session from the HttpOnly cookie if not yet authenticated.
  useEffect(() => {
    // Offline browsing already knows the server is unreachable; the reconnect
    // probe below owns resuming, so route changes do not re-bootstrap.
    if (isAuthenticated || offlineUserId || bootstrapStartedRef.current) return;
    bootstrapStartedRef.current = true;
    let cancelled = false;

    const bootstrap = async () => {
      const outcome = await resumeOrBrowseOffline();
      if (cancelled || outcome === 'resumed' || useAuth.getState().offlineUserId) return;
      clearSession();
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // run once on mount only

  // Hydrate per-user query cache after auth is established, or for the saved
  // user while browsing offline.
  useEffect(() => {
    const userId = isAuthenticated && accessToken ? jwtUserId(accessToken) : offlineUserId;
    if (!userId || hydratedForRef.current === userId) return;
    if (hydratedForRef.current && hydratedForRef.current !== userId) {
      // A different account resumed after offline browsing: drop the previous
      // account's in-memory data before loading this one's.
      queryClient.clear();
    }
    hydratedForRef.current = userId;
    hydrateQueryCacheForUser(userId);
  }, [isAuthenticated, accessToken, offlineUserId]);

  useEffect(() => {
    if (!isBootstrapping && !isAuthenticated && !offlineUserId && !authExpiredRecoveryRef.current) {
      // Clear stale cache when user is no longer authenticated.
      if (hydratedForRef.current) {
        clearQueryCacheForUser(hydratedForRef.current);
        hydratedForRef.current = null;
      }
      redirectToLogin();
    }
  }, [isAuthenticated, isBootstrapping, offlineUserId, redirectToLogin]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // While unreachable, probe the server with backoff. Once it answers, an
  // offline session resumes for real (or ends at sign-in), and an online
  // session refetches whatever failed during the outage.
  useEffect(() => {
    if (serverReachable && !offlineUserId) return;
    let cancelled = false;
    let attempt = 0;
    let timer: number | undefined;
    let inFlight = false;

    const reconnected = async () => {
      if (!useAuth.getState().offlineUserId) {
        await queryClient.invalidateQueries({ predicate: (query) => query.state.status === 'error' });
        return;
      }
      const outcome = await resumeSessionOutcome();
      if (cancelled || !mountedRef.current) return;
      if (outcome === 'resumed') {
        await queryClient.invalidateQueries();
      } else if (outcome === 'signed-out') {
        clearSession();
      }
    };

    const probe = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const reachable = typeof navigator !== 'undefined' && navigator.onLine === false
          ? false
          : await api.probeServer();
        if (cancelled) return;
        if (reachable) {
          await reconnected();
          if (useAuth.getState().offlineUserId === null) return;
        }
      } finally {
        inFlight = false;
      }
      if (cancelled) return;
      const delay = RECONNECT_PROBE_DELAYS_MS[Math.min(attempt, RECONNECT_PROBE_DELAYS_MS.length - 1)];
      attempt += 1;
      timer = window.setTimeout(() => void probe(), delay);
    };

    const probeNow = () => {
      attempt = 0;
      if (timer !== undefined) window.clearTimeout(timer);
      void probe();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') probeNow();
    };

    window.addEventListener('online', probeNow);
    window.addEventListener(RETRY_CONNECTION_EVENT, probeNow);
    document.addEventListener('visibilitychange', onVisible);
    timer = window.setTimeout(() => void probe(), RECONNECT_PROBE_DELAYS_MS[0]);

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('online', probeNow);
      window.removeEventListener(RETRY_CONNECTION_EVENT, probeNow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [serverReachable, offlineUserId, resumeSessionOutcome, clearSession]);

  useEffect(() => {
    function handleAuthExpired() {
      if (!mountedRef.current || authExpiredRecoveryRef.current) return;

      const finishExpiredSession = () => {
        if (!mountedRef.current) return;
        if (hydratedForRef.current) {
          clearQueryCacheForUser(hydratedForRef.current);
          hydratedForRef.current = null;
        }
        clearSession();
        redirectToLogin();
      };

      const recovery = (async () => {
        try {
          const outcome = await resumeOrBrowseOffline();
          if (outcome === 'resumed' || useAuth.getState().offlineUserId) return;
          finishExpiredSession();
        } catch {
          finishExpiredSession();
        } finally {
          authExpiredRecoveryRef.current = null;
        }
      })();
      authExpiredRecoveryRef.current = recovery;
    }

    window.addEventListener('riviamigo:auth-expired', handleAuthExpired);
    return () => window.removeEventListener('riviamigo:auth-expired', handleAuthExpired);
  }, [clearSession, redirectToLogin, resumeOrBrowseOffline]);

  if (isBootstrapping) return null;
  if (!isAuthenticated && !offlineUserId) return null;
  return <>{children}</>;
}
