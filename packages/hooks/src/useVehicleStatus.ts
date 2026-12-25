import { useEffect, useMemo, useRef, useCallback, useState } from 'react';
import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import type { Vehicle, VehicleStatus } from '@riviamigo/types';
import { clientLog, isClientLogEnabled, reportClientError } from '@riviamigo/ui/lib/clientDiagnostics';
import { api } from './api';
import { useAuthReady } from './useAuthState';
import { useAuth } from './useAuth';
import { queryKeys } from './queryKeys';
import { acceptClosures, settleClosures, type ClosureReadings } from './settleClosures';
import { applyNavigationMessage, clearVehicleNavigation, expireNavigationAfterDisconnect } from './useVehicleNavigation';

const DOOR_LOCK_FIELDS = [
  'door_front_left_locked',
  'door_front_right_locked',
  'door_rear_left_locked',
  'door_rear_right_locked',
] as const;
const LOCK_FIELDS = [
  ...DOOR_LOCK_FIELDS,
  'closure_frunk_locked',
  'closure_liftgate_locked',
  'closure_tailgate_locked',
  'tonneau_locked',
  'side_bin_left_locked',
  'side_bin_right_locked',
] as const;

/** When the live value of a lock was reported and when it reached this page. */
interface LockReading {
  observedAt: number | null;
  receivedAt: number;
}
type LockReadings = Partial<Record<(typeof LOCK_FIELDS)[number], LockReading>>;

interface LiveStatusStore {
  status: Record<string, VehicleStatus>;
  lockReadings: Record<string, LockReadings>;
  closureReadings: Record<string, ClosureReadings>;
  connected: Record<string, boolean>;
  setStatus: (vehicleId: string, status: Partial<VehicleStatus>) => void;
  setConnected: (vehicleId: string, connected: boolean) => void;
  removeVehicle: (vehicleId: string) => void;
}

type VehicleConnectionState = 'idle' | 'connecting' | 'online' | 'failed';

export const VEHICLE_CREDENTIALS_REFRESHED_EVENT = 'riviamigo:vehicle-credentials-refreshed';

export function notifyVehicleCredentialsRefreshed(vehicleId: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(VEHICLE_CREDENTIALS_REFRESHED_EVENT, {
    detail: { vehicleId },
  }));
}

export const useLiveStatusStore = create<LiveStatusStore>((set) => ({
  status: {},
  lockReadings: {},
  closureReadings: {},
  connected: {},
  setStatus: (vehicleId, status) =>
    set((s) => {
      const previous = s.status[vehicleId];
      const closures = acceptClosures(previous, s.closureReadings[vehicleId], status, statusTimestampMs(status));
      const next = { ...previous, ...status, ...closures.values } as VehicleStatus;
      // A delayed frame must not make the live status look older than it is.
      if (previous?.last_updated && isOlderFrame(status, previous)) next.last_updated = previous.last_updated;
      return {
        status: { ...s.status, [vehicleId]: next },
        lockReadings: { ...s.lockReadings, [vehicleId]: { ...s.lockReadings[vehicleId], ...readLocks(status) } },
        closureReadings: { ...s.closureReadings, [vehicleId]: closures.readings },
      };
    }),
  setConnected: (vehicleId, connected) =>
    set((s) => {
      const status = s.status[vehicleId];
      return {
        connected: { ...s.connected, [vehicleId]: connected },
        // The server says once that a movement ended, so while the socket is
        // down that can be missed. The next movement sends the whole map again.
        ...(!connected && status?.closure_motion
          ? { status: { ...s.status, [vehicleId]: { ...status, closure_motion: {} } } }
          : {}),
      };
    }),
  removeVehicle: (vehicleId) => set((s) => {
    const status = { ...s.status }; const connected = { ...s.connected }; const lockReadings = { ...s.lockReadings };
    const closureReadings = { ...s.closureReadings };
    delete status[vehicleId]; delete connected[vehicleId]; delete lockReadings[vehicleId]; delete closureReadings[vehicleId];
    return { status, connected, lockReadings, closureReadings };
  }),
}));

/** A live time this far ahead of our clock is wrong, and later frames may replace it. */
const IMPLAUSIBLE_LEAD_MS = 5 * 60_000;

function isOlderFrame(frame: Partial<VehicleStatus>, previous: VehicleStatus): boolean {
  const frameTime = statusTimestampMs(frame);
  const previousTime = statusTimestampMs(previous);
  return frameTime !== null && previousTime !== null
    && frameTime < previousTime && previousTime <= Date.now() + IMPLAUSIBLE_LEAD_MS;
}

function readLocks(frame: Partial<VehicleStatus>): LockReadings {
  const receivedAt = Date.now();
  const observedAt = statusTimestampMs(frame);
  const readings: LockReadings = {};
  for (const field of LOCK_FIELDS) {
    if (typeof frame[field] === 'boolean') readings[field] = { observedAt, receivedAt };
  }
  return readings;
}

const RESYNC_GAP_MS = 10_000;
const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_RECONNECT_DELAY_MS = 60_000;
const CLIENT_LIVENESS_TIMEOUT_MS = 90_000;
const CLIENT_LIVENESS_CHECK_INTERVAL_MS = 30_000;
const PROBE_RESPONSE_TIMEOUT_MS = 10_000;
const LIVE_PROBE_MESSAGE = JSON.stringify({ type: 'probe' });

// ---------------------------------------------------------------------------
// Frame trace. Enable in the browser console with
//   riviamigoLog.setLevel('trace')    (then reload)
// It records each frame's shape (message type, changed field names, and fields
// the frame would have blanked), never the values, which include location.
// ---------------------------------------------------------------------------

function traceFrame(
  vehicleId: string,
  messageType: 'partial' | 'snapshot' | 'ignored',
  patch: Partial<VehicleStatus> | null,
): void {
  if (!isClientLogEnabled('trace')) return;
  const existing = useLiveStatusStore.getState().status[vehicleId] as unknown as Record<string, unknown> | undefined;
  const changed = patch ? Object.keys(patch) : [];
  const dropouts = patch && existing
    ? Object.entries(patch)
      .filter(([k, v]) => existing[k] != null && v == null)
      .map(([k]) => k)
    : [];
  clientLog.trace('live', 'frame received', {
    vehicle_id: vehicleId,
    message_type: messageType,
    count: changed.length,
    fields: changed.join(',') || undefined,
    would_dropout: dropouts.join(',') || undefined,
  });
}

// ---------------------------------------------------------------------------
// Strips null/undefined values from a partial WS update so they don't
// overwrite previously-good sensor readings in the store. The WS server
// sends explicit nulls for fields it doesn't have in a given message;
// we treat "null in a partial update" as "not present in this message".
// Full status snapshots (vehicle_id present) are NOT filtered — nulls in a
// snapshot are intentional and mean the field is genuinely unknown.
// ---------------------------------------------------------------------------

function stripNullsFromPatch(
  raw: Partial<VehicleStatus> & { distance_to_empty_mi?: number | null },
): Partial<VehicleStatus> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== null && v !== undefined) patch[k] = v;
  }
  // range_miles alias from some server implementations
  if (patch.range_miles === undefined && raw.distance_to_empty_mi != null) {
    patch.range_miles = raw.distance_to_empty_mi;
  }
  return patch as Partial<VehicleStatus>;
}

export function useVehicleStatus(vehicleId: string | null, accessToken: string | null) {
  const queryClient = useQueryClient();
  const refreshAttemptedRef = useRef(false);
  const removedVehicleRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const openedVehicleRef = useRef<string | null>(null);
  const resyncAtRef = useRef(0);
  const resyncTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const livenessIntervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const probeTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const backoffRef = useRef(1000);
  const reconnectAttemptsRef = useRef(0);
  const connectionKeyRef = useRef<string | null>(null);
  const shouldReconnectRef = useRef(true);
  const socketCreatedAtRef = useRef<number | null>(null);
  const socketOpenedAtRef = useRef<number | null>(null);
  const lastMessageAtRef = useRef<number | null>(null);
  const setStatus = useLiveStatusStore((s) => s.setStatus);
  const setConnected = useLiveStatusStore((s) => s.setConnected);
  const [connectionState, setConnectionState] = useState<VehicleConnectionState>('idle');

  const clearProbeTimeout = useCallback(() => {
    clearTimeout(probeTimeoutRef.current);
    probeTimeoutRef.current = undefined;
  }, []);

  const cleanupSocket = useCallback(() => {
    clearTimeout(resyncTimerRef.current);
    connectionKeyRef.current = null;
    shouldReconnectRef.current = false;
    clearTimeout(reconnectRef.current);
    reconnectRef.current = undefined;
    clearProbeTimeout();
    socketCreatedAtRef.current = null;
    socketOpenedAtRef.current = null;
    lastMessageAtRef.current = null;
    if (wsRef.current) {
      const ws = wsRef.current;
      // Null out handlers before close so stale async onclose events can't
      // fire after shouldReconnectRef has been reset by a subsequent connect()
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      wsRef.current = null;
      ws.close();
    }
  }, [clearProbeTimeout]);

  const connect = useCallback(() => {
    if (removedVehicleRef.current === vehicleId) return;
    if (!vehicleId || !accessToken) {
      setConnectionState('idle');
      if (vehicleId) setConnected(vehicleId, false);
      return;
    }

    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.CONNECTING || wsRef.current.readyState === WebSocket.OPEN)
    ) {
      return;
    }

    clearTimeout(reconnectRef.current);
    reconnectRef.current = undefined;
    shouldReconnectRef.current = true;
    const ws = new WebSocket(
      `${getWebSocketBaseUrl()}/v1/vehicles/live?vehicle_id=${vehicleId}`,
      ['bearer', `bearer.${accessToken}`]
    );
    wsRef.current = ws;
    socketCreatedAtRef.current = Date.now();
    socketOpenedAtRef.current = null;
    lastMessageAtRef.current = null;
    setConnectionState('connecting');

    clientLog.debug('live', 'connecting', { vehicle_id: vehicleId, attempt: reconnectAttemptsRef.current + 1 });
    ws.onopen = () => {
      clientLog.info('live', 'connection open', { vehicle_id: vehicleId });
      refreshAttemptedRef.current = false;
      backoffRef.current = 1000;
      reconnectAttemptsRef.current = 0;
      socketOpenedAtRef.current = Date.now();
      lastMessageAtRef.current = null;
      setConnected(vehicleId, false);
      setConnectionState('connecting');
      clearProbeTimeout();
      // The server does not repeat what was missed while the socket was down,
      // so the stored status is read again: at once, or for a socket that
      // keeps dropping, RESYNC_GAP_MS after the last time.
      if (openedVehicleRef.current === vehicleId || useLiveStatusStore.getState().status[vehicleId]) {
        clearTimeout(resyncTimerRef.current);
        resyncTimerRef.current = setTimeout(() => {
          resyncAtRef.current = Date.now();
          void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.status(vehicleId) });
        }, Math.min(Math.max(resyncAtRef.current + RESYNC_GAP_MS - Date.now(), 0), RESYNC_GAP_MS));
      }
      openedVehicleRef.current = vehicleId;
      try {
        ws.send(LIVE_PROBE_MESSAGE);
        probeTimeoutRef.current = setTimeout(() => {
          if (wsRef.current !== ws) return;
          setConnected(vehicleId, false);
          setConnectionState('connecting');
          ws.close();
        }, PROBE_RESPONSE_TIMEOUT_MS);
      } catch (error) {
        reportClientError(error, {
          event: 'live.websocket_send_failed',
          area: 'websocket',
          operation: 'initial-probe',
          severity: 'warn',
        });
        ws.close();
      }
    };

    ws.onmessage = (evt) => {
      lastMessageAtRef.current = Date.now();
      clearProbeTimeout();
      setConnected(vehicleId, true);
      setConnectionState('online');
      try {
        const message = JSON.parse(evt.data as string) as
          | VehicleStatus
          | { type?: string; ts?: string; data?: Partial<VehicleStatus> };

        if (applyNavigationMessage(vehicleId, message)) {
          // Live navigation has its own store: it is not vehicle status, so it
          // must not mark the vehicle online or move its last-updated time.
          traceFrame(vehicleId, 'ignored', null);
        } else if ('data' in message && message.data) {
          // Partial update from the server. Strip null/undefined values so they
          // don't overwrite previously-good sensor readings — the server sends
          // explicit nulls for fields absent in this particular message batch.
          const patch = stripNullsFromPatch(
            message.data as Partial<VehicleStatus> & { distance_to_empty_mi?: number | null },
          );
          const data: VehicleStatus = {
            vehicle_id: vehicleId,
            is_online: true,
            last_updated: message.ts ?? new Date().toISOString(),
            ...patch,
          } as VehicleStatus;
          traceFrame(vehicleId, 'partial', data);
          setStatus(vehicleId, data);
        } else if ('vehicle_id' in message) {
          // Full status snapshot — nulls here are intentional.
          traceFrame(vehicleId, 'snapshot', message as VehicleStatus);
          setStatus(vehicleId, message as VehicleStatus);
        } else {
          // Heartbeat / control frame — ignore.
          traceFrame(vehicleId, 'ignored', null);
        }
      } catch (error) {
        reportClientError(error, {
          event: 'live.websocket_message_invalid',
          area: 'websocket',
          operation: 'message-parse',
          severity: 'warn',
        });
      }
    };

    ws.onclose = (event) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      clearProbeTimeout();
      clearTimeout(resyncTimerRef.current);
      socketCreatedAtRef.current = null;
      socketOpenedAtRef.current = null;
      lastMessageAtRef.current = null;
      setConnected(vehicleId, false);
      // Nothing confirms a route while the socket is down.
      expireNavigationAfterDisconnect(vehicleId);
      clientLog.debug('live', 'connection closed', { vehicle_id: vehicleId, code: event?.code });
      if (event?.code === 4403) {
        clientLog.warn('live', 'vehicle access removed', { vehicle_id: vehicleId });
        shouldReconnectRef.current = false;
        removedVehicleRef.current = vehicleId;
        useLiveStatusStore.getState().removeVehicle(vehicleId);
        clearVehicleNavigation(vehicleId);
        const auth = useAuth.getState();
        if (auth.activeVehicleId === vehicleId) auth.setActiveVehicleId(null);
        if (auth.defaultVehicleId === vehicleId) auth.setDefaultVehicleId(null);
        // Detail, metric, dashboard, and status keys all carry the vehicle ID.
        // A membership loss must remove every cached response for this vehicle.
        queryClient.removeQueries({ predicate: (query) => query.queryKey.includes(vehicleId) });
        queryClient.setQueryData<Vehicle[]>(queryKeys.vehicles.all, (previous) =>
          previous?.filter((vehicle) => vehicle.id !== vehicleId));
        void queryClient.invalidateQueries({ queryKey: queryKeys.vehicles.all });
        setConnectionState('idle');
        return;
      }
      if (event?.code === 4401) {
        clientLog.info('live', 'session rejected; renewing', {
          vehicle_id: vehicleId,
          retry: refreshAttemptedRef.current,
        });
        shouldReconnectRef.current = false;
        setConnectionState('connecting');
        if (refreshAttemptedRef.current) { useAuth.getState().clearSession(); return; }
        refreshAttemptedRef.current = true;
        const renewalKey = connectionKeyRef.current;
        const renew = () => {
          void api.refresh().catch((error: unknown) => {
            if (connectionKeyRef.current !== renewalKey) return;
            const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
            if (status === 401 || status === 403) { useAuth.getState().clearSession(); return; }
            setConnectionState('failed');
            // Keep the session on transient failures and retry renewal itself;
            // reconnecting with the expired JWT cannot recover authentication.
            reconnectRef.current = setTimeout(renew, backoffRef.current);
            backoffRef.current = Math.min(backoffRef.current * 2, MAX_RECONNECT_DELAY_MS);
          });
        };
        renew();
        return;
      }
      if (!shouldReconnectRef.current) {
        setConnectionState('idle');
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('connecting');
        return;
      }

      reconnectAttemptsRef.current += 1;
      clientLog.debug('live', 'reconnect scheduled', {
        vehicle_id: vehicleId,
        attempt: reconnectAttemptsRef.current,
        delay_ms: backoffRef.current,
      });
      if (reconnectAttemptsRef.current === MAX_RECONNECT_ATTEMPTS + 1) {
        clientLog.warn('live', 'connection unavailable; still retrying', { vehicle_id: vehicleId });
      }
      if (reconnectAttemptsRef.current > MAX_RECONNECT_ATTEMPTS) {
        // Signal persistent failure so the UI can show a warning, but keep
        // retrying at the max-backoff interval rather than giving up forever.
        // The user should not have to reload the page to recover from a flaky
        // network; the hook will silently recover once the server is reachable.
        setConnectionState('failed');
      } else {
        setConnectionState('connecting');
      }
      reconnectRef.current = setTimeout(() => {
        backoffRef.current = Math.min(backoffRef.current * 2, MAX_RECONNECT_DELAY_MS);
        connect();
      }, backoffRef.current);
    };

    ws.onerror = () => {
      reportClientError(new Error('Live status websocket failed'), {
        event: 'live.websocket_error',
        area: 'websocket',
        operation: 'live-status',
        severity: 'warn',
      });
      ws.close();
    };
  }, [
    accessToken,
    clearProbeTimeout,
    setConnected,
    setStatus,
    vehicleId,
    queryClient,
  ]);

  const forceReconnect = useCallback(() => {
    if (!shouldReconnectRef.current) return;
    clearProbeTimeout();
    const ws = wsRef.current;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      wsRef.current = null;
      connect();
      return;
    }
    if (ws.readyState === WebSocket.CLOSING) return;
    if (vehicleId) setConnected(vehicleId, false);
    setConnectionState('connecting');
    ws.close();
  }, [clearProbeTimeout, connect, setConnected, vehicleId]);

  const sendProbe = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;

    clearProbeTimeout();
    try {
      ws.send(LIVE_PROBE_MESSAGE);
      probeTimeoutRef.current = setTimeout(() => {
        if (wsRef.current !== ws) return;
        if (vehicleId) setConnected(vehicleId, false);
        setConnectionState('connecting');
        ws.close();
      }, PROBE_RESPONSE_TIMEOUT_MS);
      return true;
    } catch (error) {
      reportClientError(error, {
        event: 'live.websocket_send_failed',
        area: 'websocket',
        operation: 'liveness-probe',
        severity: 'warn',
      });
      forceReconnect();
      return false;
    }
  }, [clearProbeTimeout, forceReconnect, setConnected, vehicleId]);

  useEffect(() => {
    if (removedVehicleRef.current !== vehicleId) removedVehicleRef.current = null;
    const connectionKey = vehicleId && accessToken ? `${vehicleId}:${accessToken}` : null;
    if (connectionKeyRef.current !== connectionKey) {
      connectionKeyRef.current = connectionKey;
      reconnectAttemptsRef.current = 0;
      backoffRef.current = 1000;
    }

    connect();

    const handleWake = () => {
      if (
        !shouldReconnectRef.current ||
        !vehicleId ||
        !accessToken ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) return;

      backoffRef.current = 1000;
      reconnectAttemptsRef.current = 0;
      const ws = wsRef.current;
      if (!ws) {
        connect();
        return;
      }

      if (ws.readyState === WebSocket.OPEN) {
        const lastMessageAt = lastMessageAtRef.current;
        if (
          lastMessageAt === null ||
          Date.now() - lastMessageAt >= CLIENT_LIVENESS_TIMEOUT_MS
        ) {
          forceReconnect();
          return;
        }
        sendProbe();
        return;
      }

      if (
        ws.readyState === WebSocket.CONNECTING &&
        socketCreatedAtRef.current !== null &&
        Date.now() - socketCreatedAtRef.current >= PROBE_RESPONSE_TIMEOUT_MS
      ) {
        forceReconnect();
      }
    };

    const handleOffline = () => {
      clearTimeout(reconnectRef.current);
      reconnectRef.current = undefined;
      if (vehicleId) setConnected(vehicleId, false);
      setConnectionState('connecting');
      const ws = wsRef.current;
      if (ws && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING) {
        ws.close();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') handleWake();
    };

    const handleCredentialsRefreshed = (event: Event) => {
      const refreshedVehicleId = (event as CustomEvent<{ vehicleId?: string }>).detail?.vehicleId;
      if (refreshedVehicleId && refreshedVehicleId !== vehicleId) return;
      backoffRef.current = 1000;
      reconnectAttemptsRef.current = 0;
      forceReconnect();
    };

    const checkLiveness = () => {
      if (!shouldReconnectRef.current || document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (!ws) {
        if (!reconnectRef.current) connect();
        return;
      }

      const referenceTime = lastMessageAtRef.current ?? socketOpenedAtRef.current;
      if (referenceTime !== null && Date.now() - referenceTime >= CLIENT_LIVENESS_TIMEOUT_MS) {
        forceReconnect();
      }
    };

    window.addEventListener('online', handleWake);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleWake);
    window.addEventListener(VEHICLE_CREDENTIALS_REFRESHED_EVENT, handleCredentialsRefreshed);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    livenessIntervalRef.current = setInterval(checkLiveness, CLIENT_LIVENESS_CHECK_INTERVAL_MS);

    return () => {
      window.removeEventListener('online', handleWake);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener(VEHICLE_CREDENTIALS_REFRESHED_EVENT, handleCredentialsRefreshed);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearInterval(livenessIntervalRef.current);
      livenessIntervalRef.current = undefined;
      cleanupSocket();
      // This closes the socket without its close handler running.
      if (vehicleId) expireNavigationAfterDisconnect(vehicleId);
    };
  }, [
    accessToken,
    cleanupSocket,
    connect,
    forceReconnect,
    sendProbe,
    setConnected,
    vehicleId,
  ]);

  const status = useLiveStatusStore((s) => (vehicleId ? s.status[vehicleId] : null));
  const connected = useLiveStatusStore((s) => (vehicleId ? s.connected[vehicleId] ?? false : false));

  return { status: status ?? null, connected, connectionState };
}

/**
 * When the request behind each stored status began. The server reads the locks
 * near the start of it, however long the answer takes.
 */
const storedRequestedAt = new WeakMap<object, number>();

async function fetchStoredStatus(vehicleId: string): Promise<VehicleStatus> {
  const requestedAt = Date.now();
  const status = await api.vehicleStatus(vehicleId);
  storedRequestedAt.set(status, requestedAt);
  return status;
}

/** React Query's own sharing, which keeps an unchanged object, plus its new time. */
function shareStoredStatus(previous: unknown, next: unknown): unknown {
  const shared: unknown = replaceEqualDeep(previous, next);
  const requestedAt = storedRequestedAt.get(next as object);
  if (requestedAt !== undefined) storedRequestedAt.set(shared as object, requestedAt);
  return shared;
}

export function useCurrentVehicleStatus(vehicleId: string | null) {
  const liveStatus = useLiveStatusStore((s) => (vehicleId ? s.status[vehicleId] : null));
  const lockReadings = useLiveStatusStore((s) => (vehicleId ? s.lockReadings[vehicleId] : undefined));
  const closureReadings = useLiveStatusStore((s) => (vehicleId ? s.closureReadings[vehicleId] : undefined));
  const authReady = useAuthReady();

  const query = useQuery({
    queryKey: queryKeys.vehicles.status(vehicleId),
    queryFn: () => fetchStoredStatus(vehicleId!),
    structuralSharing: shareStoredStatus,
    enabled: authReady && !!vehicleId,
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchOnReconnect: true,
    refetchOnWindowFocus: 'always',
    // No placeholder: the previous status can only be another vehicle's.
  });

  // The merge builds a new object, so it is kept until one of its sources
  // changes. Consumers key effects and memos on this object: one rebuilt on
  // every render turns an effect that copies it into state into a render loop.
  const data = useMemo(
    () => mergeVehicleStatus(query.data ?? null, liveStatus ?? null, lockReadings, closureReadings, query.dataUpdatedAt),
    [query.data, liveStatus, lockReadings, closureReadings, query.dataUpdatedAt],
  );

  return { ...query, data };
}

function mergeVehicleStatus(
  storedStatus: VehicleStatus | null,
  liveStatus: VehicleStatus | null,
  lockReadings: LockReadings | undefined,
  closureReadings: ClosureReadings | undefined,
  storedFetchedAt: number,
): VehicleStatus | null {
  if (storedStatus && liveStatus) {
    const storedTime = statusTimestampMs(storedStatus);
    const liveTime = statusTimestampMs(liveStatus);
    const liveIsNewest = liveTime !== null && (storedTime === null || liveTime >= storedTime);
    const base = liveIsNewest ? storedStatus : liveStatus;
    const preferred = liveIsNewest ? liveStatus : storedStatus;

    const merged = mergeDefinedStatus(base, preferred);
    const requestedAt = storedRequestedAt.get(storedStatus) ?? storedFetchedAt;
    const closuresSettled = settleClosures(merged, storedStatus, liveStatus, closureReadings, storedTime, requestedAt);
    return withCombinedDoorLock(settleLocks(closuresSettled, storedStatus, liveStatus, lockReadings, storedFetchedAt));
  }

  return liveStatus ?? storedStatus ?? null;
}

function mergeDefinedStatus(base: VehicleStatus, preferred: VehicleStatus): VehicleStatus {
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(preferred)) {
    if (value !== null && value !== undefined) {
      merged[key] = value;
    }
  }
  return merged as unknown as VehicleStatus;
}

/** Longer than the server needs to store a frame it has just published. */
const STORED_LOCK_LAG_MS = 10_000;

/**
 * Settles each lock on which the live and stored status differ.
 *
 * The live status keeps a lock's last report while the socket is down, and any
 * later frame then makes that whole status the newest, so a lock is judged by
 * its own report instead. When the stored status was requested too soon after
 * that report to tell which is newer, the lock is shown unlocked: that is the
 * safer mistake, and the next refetch corrects it.
 */
function settleLocks(
  merged: VehicleStatus,
  storedStatus: VehicleStatus,
  liveStatus: VehicleStatus,
  readings: LockReadings | undefined,
  storedFetchedAt: number,
): VehicleStatus {
  const storedAt = statusTimestampMs(storedStatus);
  const requestedAt = storedRequestedAt.get(storedStatus) ?? storedFetchedAt;
  const settled = { ...merged };
  for (const field of LOCK_FIELDS) {
    const stored = storedStatus[field];
    const live = liveStatus[field];
    const reading = readings?.[field];
    if (!reading || typeof stored !== 'boolean' || typeof live !== 'boolean' || stored === live) continue;
    const fetchedBefore = storedFetchedAt <= reading.receivedAt;
    // The server has not stored the live report, for example during an outage.
    const notStoredYet = storedAt !== null && storedAt < reportTime(reading, live);
    if (fetchedBefore || notStoredYet) settled[field] = live;
    else settled[field] = requestedAt - reading.receivedAt >= STORED_LOCK_LAG_MS ? stored : false;
  }
  return settled;
}

/**
 * A report dated after it arrived has a wrong time or met a slow browser clock.
 * For a lock the arrival counts, so it cannot hold off a stored unlock; for an
 * unlock its own time does, unless that is impossible.
 */
function reportTime({ observedAt, receivedAt }: LockReading, locked: boolean): number {
  const lead = locked ? 0 : IMPLAUSIBLE_LEAD_MS;
  return observedAt !== null && observedAt <= receivedAt + lead ? observedAt : receivedAt;
}

/**
 * Live frames carry each door's lock but not the server's combined value, so
 * the combined value is worked out again from the merged doors by the same
 * rule. Until all four doors are known the server's value stands.
 */
function withCombinedDoorLock(status: VehicleStatus): VehicleStatus {
  const doors = DOOR_LOCK_FIELDS.map((field) => status[field]);
  if (!doors.every((locked) => typeof locked === 'boolean')) return status;
  return { ...status, doors_locked: doors.every(Boolean) };
}

function statusTimestampMs(status: Partial<VehicleStatus>): number | null {
  const timestamp = status.last_updated ?? status.last_event_at;
  if (!timestamp) return null;
  const value = new Date(timestamp).getTime();
  return Number.isFinite(value) ? value : null;
}

export function getWebSocketBaseUrl(
  configuredBaseUrl = (() => {
    const env = import.meta as { env?: { VITE_WS_URL?: string; VITE_API_URL?: string; VITE_RIVIAMIGO_API_BASE_URL?: string } };
    return env.env?.VITE_WS_URL ?? env.env?.VITE_API_URL ?? env.env?.VITE_RIVIAMIGO_API_BASE_URL;
  })(),
  location: Pick<Location, 'hostname' | 'origin'> | undefined = typeof window === 'undefined' ? undefined : window.location,
) {
  if (!location) return 'ws://localhost:3001';

  if (configuredBaseUrl) {
    try {
      const url = new URL(configuredBaseUrl, location.origin);
      const isLoopbackTarget = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
      if (!isLoopbackTarget) {
        return url.toString().replace(/^https?/, (m) => m === 'https' ? 'wss' : 'ws').replace(/\/$/, '');
      }
    } catch {
      return configuredBaseUrl.replace(/^https?/, (m) => m === 'https' ? 'wss' : 'ws').replace(/\/$/, '');
    }
  }

  return location.origin.replace(/^https?/, (m) => m === 'https' ? 'wss' : 'ws');
}
