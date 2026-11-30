import { create } from 'zustand';

/**
 * Whether the Riviamigo server answered recently.
 *
 * The transport reports every response and every connection failure here, so
 * the app can tell "signed out" apart from "the server is unreachable" and
 * keep showing data saved on this device instead of bouncing to sign-in.
 */
interface ServerReachabilityState {
  reachable: boolean;
  /** Epoch ms of the failure that marked the server unreachable. */
  unreachableSince: number | null;
}

export const useServerReachability = create<ServerReachabilityState>()(() => ({
  reachable: true,
  unreachableSince: null,
}));

export function reportServerReachable(): void {
  if (useServerReachability.getState().reachable) return;
  useServerReachability.setState({ reachable: true, unreachableSince: null });
}

export function reportServerUnreachable(now: number = Date.now()): void {
  if (!useServerReachability.getState().reachable) return;
  useServerReachability.setState({ reachable: false, unreachableSince: now });
}

/** Gateway statuses that can mean "the app server is down". */
const GATEWAY_UNAVAILABLE_STATUSES = new Set([502, 503, 504]);

/**
 * A gateway status only means the server is unreachable when the response did
 * not come from the Riviamigo API. The API itself returns 502/503/504 with its
 * JSON error envelope (for example when Rivian is unavailable), and that is a
 * reachable server reporting an upstream problem.
 */
export function isGatewayUnavailableResponse(status: number, hasApiErrorEnvelope: boolean): boolean {
  return GATEWAY_UNAVAILABLE_STATUSES.has(status) && !hasApiErrorEnvelope;
}

/** Error codes the transport assigns when the server could not be reached. */
export const SERVER_UNREACHABLE_CODES = new Set(['NETWORK_ERROR', 'SERVER_UNAVAILABLE']);

/**
 * True when a request failed because the server could not be reached: no
 * connection, a timeout, or a gateway reporting the upstream unavailable.
 * Authentication and validation failures are deliberately excluded.
 */
export function isServerUnreachableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; name?: unknown };
  if (typeof candidate.code === 'string' && SERVER_UNREACHABLE_CODES.has(candidate.code)) return true;
  return candidate.name === 'AbortError' || candidate.name === 'TimeoutError';
}
