import {
  classifyGatewayResponse,
  isApiErrorEnvelope,
  reportServerReachable,
  reportServerUnreachable,
  type ProbeResult,
} from '../serverReachability';

/**
 * Cheap reachability check against the public, unauthenticated auth config
 * endpoint. It bypasses the client-side rate-limit cooldown (which would
 * otherwise answer without contacting the server), does not follow
 * redirects, and gives up after ten seconds.
 */
export async function probeServerAt(base: string): Promise<ProbeResult> {
  let res: Response;
  try {
    res = await fetch(`${base}/v1/auth/config`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'manual',
      signal: timeoutSignal(10_000),
    });
  } catch {
    return 'unreachable';
  }
  // This endpoint never redirects or rejects on its own. A redirect or an
  // authentication failure comes from a gateway asking the user to sign in.
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) return 'reauthenticate';
  const body = res.ok ? null : await res.json().catch(() => null);
  if (classifyGatewayResponse(res.status, isApiErrorEnvelope(body)) !== null) {
    reportServerUnreachable();
    return 'unreachable';
  }
  reportServerReachable();
  return 'reachable';
}

/** `AbortSignal.timeout`, with a fallback for browsers without it (iOS 15 and earlier). */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
