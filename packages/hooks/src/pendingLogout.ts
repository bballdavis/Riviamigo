/**
 * A sign-out the server has not confirmed yet.
 *
 * Signing out clears this device at once, but revoking the server session
 * needs the server. When that request fails (offline, server restarting), the
 * refresh cookie stays valid, and the next page load would silently resume
 * the session. This marker makes the next request that reaches the server
 * finish the sign-out first. A new sign-in settles it the same way.
 */
import { isServerUnreachableError } from './serverReachability';

const PENDING_LOGOUT_KEY = 'rm-pending-logout';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function markPendingLogout(): void {
  storage()?.setItem(PENDING_LOGOUT_KEY, '1');
}

export function hasPendingLogout(): boolean {
  return storage()?.getItem(PENDING_LOGOUT_KEY) === '1';
}

export function clearPendingLogout(): void {
  storage()?.removeItem(PENDING_LOGOUT_KEY);
}

/**
 * Finish a sign-out the server never confirmed before starting a new
 * session, so the new sign-in is not undone by it. When the server cannot be
 * reached the marker stays and the error is rethrown: the sign-in could not
 * succeed anyway, and clearing the marker would let the signed-out session
 * resume later. Any answer from the server settles it, because the server's
 * sign-out revokes from the refresh cookie alone and always succeeds.
 */
export async function settlePendingLogout(logout: () => Promise<void>): Promise<void> {
  if (!hasPendingLogout()) return;
  try {
    await logout();
  } catch (error) {
    if (isServerUnreachableError(error, { includeTimeouts: true })) throw error;
  }
  clearPendingLogout();
}
