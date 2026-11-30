import { api, useAuth, useServerReachability } from '@riviamigo/hooks';
import { queryClient } from '../../queryClient';

/** Reconnect probe backoff while the server is unreachable. */
export const RECONNECT_PROBE_DELAYS_MS = [5_000, 10_000, 20_000, 30_000, 60_000];
/** Event the offline banner dispatches for an immediate reconnect attempt. */
export const RETRY_CONNECTION_EVENT = 'riviamigo:retry-connection';
/** A gateway sign-in prompt reloads the page at most once in this window. */
const REAUTH_RELOAD_COOLDOWN_MS = 2 * 60 * 1000;
const REAUTH_RELOAD_KEY = 'rm-reauth-reload-at';

function needsProbe(): boolean {
  return !useServerReachability.getState().reachable || Boolean(useAuth.getState().offlineUserId);
}

/**
 * A gateway in front of Riviamigo wants the user to sign in again. Only a
 * full navigation can show its sign-in page. Guarded so a gateway that keeps
 * rejecting background requests cannot cause a reload loop.
 */
function reloadForGatewaySignIn(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(REAUTH_RELOAD_KEY) ?? 0);
    if (Date.now() - last < REAUTH_RELOAD_COOLDOWN_MS) return false;
    window.sessionStorage.setItem(REAUTH_RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/**
 * Probe the server with backoff whenever it is unreachable or the app is
 * browsing saved data offline. When the server answers, an offline session
 * resumes for real (or ends at sign-in) and an online session refetches
 * queries that failed during the outage.
 *
 * It reads the stores directly instead of re-running on their changes: a
 * successful probe itself flips reachability, and the reconnect work that
 * follows must not be cancelled by that flip. Returns a disposer.
 */
export function startReconnectProbe(): () => void {
  let disposed = false;
  let attempt = 0;
  let timer: number | undefined;
  let inFlight = false;

  const reconnected = async () => {
    if (!useAuth.getState().offlineUserId) {
      await queryClient.invalidateQueries({ predicate: (query) => query.state.status === 'error' });
      return;
    }
    const outcome = await useAuth.getState().resumeSessionOutcome();
    if (disposed) return;
    if (outcome === 'resumed') {
      await queryClient.invalidateQueries();
    } else if (outcome === 'signed-out') {
      useAuth.getState().clearSession();
    }
  };

  const schedule = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    if (disposed || !needsProbe()) {
      attempt = 0;
      return;
    }
    const delay = RECONNECT_PROBE_DELAYS_MS[Math.min(attempt, RECONNECT_PROBE_DELAYS_MS.length - 1)];
    attempt += 1;
    timer = window.setTimeout(() => void probe(), delay);
  };

  const probe = async (force = false) => {
    if (disposed || inFlight || (!force && !needsProbe())) return;
    inFlight = true;
    try {
      const result = typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'unreachable'
        : await api.probeServer();
      if (disposed) return;
      if (result === 'reauthenticate' && reloadForGatewaySignIn()) return;
      if (result === 'reachable') {
        attempt = 0;
        await reconnected();
      }
    } finally {
      inFlight = false;
    }
    schedule();
  };

  const probeNow = () => {
    attempt = 0;
    if (timer !== undefined) window.clearTimeout(timer);
    void probe(true);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && needsProbe()) probeNow();
  };

  const unsubscribeReachability = useServerReachability.subscribe((state, previous) => {
    if (previous.reachable && !state.reachable) schedule();
  });
  const unsubscribeAuth = useAuth.subscribe((state, previous) => {
    if (!previous.offlineUserId && state.offlineUserId) schedule();
  });
  window.addEventListener('online', probeNow);
  window.addEventListener(RETRY_CONNECTION_EVENT, probeNow);
  document.addEventListener('visibilitychange', onVisible);
  schedule();

  return () => {
    disposed = true;
    if (timer !== undefined) window.clearTimeout(timer);
    unsubscribeReachability();
    unsubscribeAuth();
    window.removeEventListener('online', probeNow);
    window.removeEventListener(RETRY_CONNECTION_EVENT, probeNow);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
