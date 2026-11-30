import { useSyncExternalStore } from 'react';
import { clientLog } from '@riviamigo/ui/lib/clientDiagnostics';
import { OWNED_CACHE_PREFIX, SKIP_WAITING_MESSAGE } from './serviceWorkerRouting';

/** How often a long-lived tab asks the server for a newer worker. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface ServiceWorkerState {
  /** A newer build is installed and waiting for the user to reload into it. */
  updateReady: boolean;
  /** The user accepted the update in this tab and the reload is in progress. */
  applyingUpdate: boolean;
}

let state: ServiceWorkerState = { updateReady: false, applyingUpdate: false };
const listeners = new Set<() => void>();
let waitingWorker: ServiceWorker | null = null;

function setState(next: Partial<ServiceWorkerState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useServiceWorkerState(): ServiceWorkerState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

function trackWaiting(worker: ServiceWorker | null) {
  if (!worker) return;
  waitingWorker = worker;
  setState({ updateReady: true });
}

/**
 * Activate the waiting build. The page reloads once the new worker controls
 * it, so every module comes from the same build.
 */
export function applyServiceWorkerUpdate() {
  // Another tab may already have activated the new build; then this tab only
  // needs to reload into it.
  if (!waitingWorker || waitingWorker.state !== 'installed') {
    window.location.reload();
    return;
  }
  setState({ applyingUpdate: true });
  waitingWorker.postMessage({ type: SKIP_WAITING_MESSAGE });
}

export interface RegisterServiceWorkerOptions {
  enabled: boolean;
  /** Escape hatch for operators: unregister any existing worker. */
  disabled?: boolean;
}

export async function registerServiceWorker({ enabled, disabled = false }: RegisterServiceWorkerOptions) {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const container = navigator.serviceWorker;

  if (disabled) {
    const registrations = await container.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(OWNED_CACHE_PREFIX)).map((name) => caches.delete(name)));
    }
    if (registrations.length > 0) clientLog.info('pwa', 'service worker removed by configuration');
    return;
  }
  // Workers need a secure context: HTTPS, or localhost during development.
  if (!enabled || !window.isSecureContext) return;

  let reloadRequested = false;
  // A tab with no controller at load is on its first install; the worker
  // claiming it is not an update.
  const loadedUnderWorker = Boolean(container.controller);
  container.addEventListener('controllerchange', () => {
    // Only the tab that applied the update reloads itself. Other open tabs
    // keep running their loaded build (the worker keeps that build's assets
    // for them) and keep offering Reload, which now just reloads, so unsaved
    // work there is never discarded.
    if (!state.applyingUpdate) {
      waitingWorker = null;
      if (loadedUnderWorker) setState({ updateReady: true });
      return;
    }
    if (reloadRequested) return;
    reloadRequested = true;
    window.location.reload();
  });

  try {
    const registration = await container.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    clientLog.debug('pwa', 'service worker registered');

    // A worker that finished installing while no tab was watching.
    if (registration.waiting && container.controller) trackWaiting(registration.waiting);

    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        // With no controller this is the first install, not an update.
        if (installing.state === 'installed' && container.controller) trackWaiting(installing);
      });
    });

    const checkForUpdate = () => {
      registration.update().catch(() => {
        // Offline or the server is restarting; the next check retries.
      });
    };
    window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
  } catch (error) {
    clientLog.warn('pwa', 'service worker registration failed', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}

/** Test-only reset of module state. */
export function resetServiceWorkerStateForTests() {
  waitingWorker = null;
  state = { updateReady: false, applyingUpdate: false };
  listeners.forEach((listener) => listener());
}
