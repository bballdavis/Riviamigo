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
  /**
   * A gateway in front of Riviamigo (Cloudflare Access, Authentik, ...) is
   * asking the user to sign in again; only a full page load can show it.
   */
  gatewaySignInRequired: boolean;
}

export const useServerReachability = create<ServerReachabilityState>()(() => ({
  reachable: true,
  unreachableSince: null,
  gatewaySignInRequired: false,
}));

export function reportServerReachable(): void {
  const state = useServerReachability.getState();
  if (state.reachable && !state.gatewaySignInRequired) return;
  useServerReachability.setState({ reachable: true, unreachableSince: null, gatewaySignInRequired: false });
}

export function reportGatewaySignInRequired(): void {
  if (useServerReachability.getState().gatewaySignInRequired) return;
  useServerReachability.setState({ gatewaySignInRequired: true });
}

export function reportServerUnreachable(now: number = Date.now()): void {
  if (!useServerReachability.getState().reachable) return;
  useServerReachability.setState({ reachable: false, unreachableSince: now });
}

/**
 * Gateway statuses that mean the app server could not be reached: bad
 * gateway, service unavailable, and Cloudflare's origin-down codes (520-523,
 * and 530 when a Cloudflare Tunnel is down).
 */
const GATEWAY_UNAVAILABLE_STATUSES = new Set([502, 503, 520, 521, 522, 523, 530]);
/**
 * Gateway timeouts (504, and Cloudflare's 524). These usually mean one slow
 * request, not an outage, so on their own they never switch the app to its
 * offline state; only the session bootstrap and the reachability probe, which
 * are cheap, treat them as unreachable.
 */
const GATEWAY_TIMEOUT_STATUSES = new Set([504, 524]);

/**
 * Whether a body is the Riviamigo API's own error envelope. The API also
 * returns 502/503/504 (for example when Rivian is unavailable); those come
 * from a reachable server reporting an upstream problem.
 */
export function isApiErrorEnvelope(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const error = (body as { error?: unknown }).error;
  return Boolean(error) && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string';
}

export type GatewayFailure = 'unavailable' | 'timeout' | null;

/** Classify a non-API gateway response; API envelopes are never gateway failures. */
export function classifyGatewayResponse(status: number, hasApiErrorEnvelope: boolean): GatewayFailure {
  if (hasApiErrorEnvelope) return null;
  if (GATEWAY_UNAVAILABLE_STATUSES.has(status)) return 'unavailable';
  if (GATEWAY_TIMEOUT_STATUSES.has(status)) return 'timeout';
  return null;
}

/** Error codes the transport assigns when the server could not be reached. */
export const SERVER_UNREACHABLE_CODES = new Set(['NETWORK_ERROR', 'SERVER_UNAVAILABLE']);
/** Assigned to a bare gateway timeout. */
export const GATEWAY_TIMEOUT_CODE = 'GATEWAY_TIMEOUT';

/**
 * True when a request failed because the server could not be reached: no
 * connection, a timeout, or a gateway reporting the upstream unavailable.
 * Authentication and validation failures are deliberately excluded. Pass
 * `includeTimeouts` for cheap requests (bootstrap, probe) where a gateway
 * timeout does mean the API is not answering.
 */
export function isServerUnreachableError(error: unknown, options: { includeTimeouts?: boolean } = {}): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; name?: unknown };
  if (typeof candidate.code === 'string' && SERVER_UNREACHABLE_CODES.has(candidate.code)) return true;
  if (options.includeTimeouts && candidate.code === GATEWAY_TIMEOUT_CODE) return true;
  return candidate.name === 'AbortError' || candidate.name === 'TimeoutError';
}

/**
 * Result of a reachability probe.
 * - `reachable`: the API answered.
 * - `unreachable`: no connection, a gateway outage, or no answer in time.
 * - `reauthenticate`: a gateway in front of Riviamigo (Cloudflare Access,
 *   Authentik, ...) wants the user to sign in again; only a full page load
 *   can show its sign-in page.
 */
export type ProbeResult = 'reachable' | 'unreachable' | 'reauthenticate';
