import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  isServerUnreachableError,
  reportServerReachable,
  useAuth,
  useServerReachability,
} from '@riviamigo/hooks';

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('server reachability', () => {
  beforeEach(() => {
    api.setToken('test-token');
    reportServerReachable();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    reportServerReachable();
    localStorage.removeItem('rm-pending-logout');
  });

  it('marks the server unreachable on a connection failure and reachable on the next response', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const failure = await api.listVehicles().catch((error: unknown) => error);
    expect(isServerUnreachableError(failure)).toBe(true);
    expect(useServerReachability.getState().reachable).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse([], 200));
    await api.listVehicles();
    expect(useServerReachability.getState().reachable).toBe(true);
  });

  it('labels a bare gateway 502 as the server being unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 502 }));
    const failure = await api.listVehicles().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 502, code: 'SERVER_UNAVAILABLE' });
    expect(isServerUnreachableError(failure)).toBe(true);
    expect(useServerReachability.getState().reachable).toBe(false);
  });

  it('treats an API-issued 503 as a reachable server reporting an upstream problem', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Rivian is unavailable' } }, 503)
    );
    const failure = await api.listVehicles().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(isServerUnreachableError(failure)).toBe(false);
    expect(useServerReachability.getState().reachable).toBe(true);
  });

  it('leaves outage notices to the offline banner instead of toasting every failed request', async () => {
    const toasts: string[] = [];
    const onToast = (event: Event) => toasts.push((event as CustomEvent<{ title: string }>).detail.title);
    window.addEventListener('riviamigo:toast', onToast);
    try {
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await api.listVehicles().catch(() => undefined);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
      await api.listVehicles().catch(() => undefined);
      expect(toasts).toEqual([]);

      // Other failures from a reachable server still toast as before.
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        jsonResponse({ error: { code: 'FORBIDDEN', message: 'no' } }, 403)
      );
      await api.listVehicles().catch(() => undefined);
      expect(toasts).toEqual(['Access denied']);
    } finally {
      window.removeEventListener('riviamigo:toast', onToast);
    }
  });

  it('does not treat a caller-cancelled request as an outage', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    await api.listVehicles().catch(() => undefined);
    expect(useServerReachability.getState().reachable).toBe(true);
  });

  it('probes the public auth config endpoint without a bearer token or redirects', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({}, 200));
    await expect(api.probeServer()).resolves.toBe('reachable');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toContain('/v1/auth/config');
    expect(init?.headers).toBeUndefined();
    expect(init?.redirect).toBe('manual');

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api.probeServer()).resolves.toBe('unreachable');
  });

  it('tells a gateway sign-in prompt and gateway outages apart from a reachable API', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>Sign in</html>', { status: 401 }));
    await expect(api.probeServer()).resolves.toBe('reauthenticate');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('origin down', { status: 530 }));
    await expect(api.probeServer()).resolves.toBe('unreachable');
    expect(useServerReachability.getState().reachable).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('timeout', { status: 504 }));
    await expect(api.probeServer()).resolves.toBe('unreachable');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Rivian' } }, 503)
    );
    await expect(api.probeServer()).resolves.toBe('reachable');
    expect(useServerReachability.getState().reachable).toBe(true);
  });

  it('does not take a slow request\u2019s gateway timeout as an outage', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>504</html>', { status: 504 }));
    const failure = await api.listVehicles().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 504, code: 'GATEWAY_TIMEOUT' });
    expect(isServerUnreachableError(failure)).toBe(false);
    expect(isServerUnreachableError(failure, { includeTimeouts: true })).toBe(true);
    expect(useServerReachability.getState().reachable).toBe(true);
  });

  it('treats Cloudflare origin-down codes as outages and only real API envelopes as API errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('tunnel down', { status: 530 }));
    await expect(api.listVehicles()).rejects.toMatchObject({ code: 'SERVER_UNAVAILABLE' });
    reportServerReachable();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'upstream timeout' }, 502));
    await expect(api.listVehicles()).rejects.toMatchObject({ code: 'SERVER_UNAVAILABLE' });
  });

  it('classifies session resume outcomes for the auth guard', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(useAuth.getState().resumeSessionOutcome()).resolves.toBe('unreachable');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(useAuth.getState().resumeSessionOutcome()).resolves.toBe('signed-out');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'no session' } }, 401)
    );
    await expect(useAuth.getState().resumeSessionOutcome()).resolves.toBe('signed-out');
  });

  it('switches to offline browsing in the same update that ends bootstrapping', async () => {
    useAuth.setState({ userId: 'user-saved', isBootstrapping: true, isAuthenticated: false, offlineUserId: null });
    const observed: Array<{ isBootstrapping: boolean; offlineUserId: string | null }> = [];
    const unsubscribe = useAuth.subscribe((state) => {
      observed.push({ isBootstrapping: state.isBootstrapping, offlineUserId: state.offlineUserId });
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const allowOffline = vi.fn().mockReturnValue(true);
    await expect(useAuth.getState().resumeSessionOutcome({ allowOffline })).resolves.toBe('unreachable');
    unsubscribe();

    expect(allowOffline).toHaveBeenCalledWith('user-saved');
    expect(useAuth.getState().offlineUserId).toBe('user-saved');
    // No observer ever saw "done bootstrapping, signed out, not offline".
    expect(observed.some((state) => !state.isBootstrapping && !state.offlineUserId)).toBe(false);
    useAuth.getState().clearSession();
  });

  it('does not browse offline when the fallback declines', async () => {
    useAuth.setState({ userId: 'user-empty', isBootstrapping: true, offlineUserId: null });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(
      useAuth.getState().resumeSessionOutcome({ allowOffline: () => false })
    ).resolves.toBe('unreachable');
    expect(useAuth.getState().offlineUserId).toBeNull();
    expect(useAuth.getState().isBootstrapping).toBe(false);
    useAuth.getState().clearSession();
  });

  it('finishes a sign-out the server never confirmed before any session can resume', async () => {
    useAuth.setState({ accessToken: 'token', isAuthenticated: true, userId: 'user-out', isBootstrapping: false });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await useAuth.getState().logout();
    expect(localStorage.getItem('rm-pending-logout')).toBe('1');
    expect(useAuth.getState().isAuthenticated).toBe(false);

    // Still unreachable: no resume, no offline browsing.
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(
      useAuth.getState().resumeSessionOutcome({ allowOffline: () => true })
    ).resolves.toBe('unreachable');
    expect(useAuth.getState().offlineUserId).toBeNull();

    // Reachable: revoke the server session instead of resuming it.
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(useAuth.getState().resumeSessionOutcome()).resolves.toBe('signed-out');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/auth/logout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('rm-pending-logout')).toBeNull();
    expect(useAuth.getState().isAuthenticated).toBe(false);
  });

  it('settles a pending sign-out before a new password sign-in', async () => {
    localStorage.setItem('rm-pending-logout', '1');
    const token = `h.${btoa(JSON.stringify({ sub: 'user-new' }))}.s`;
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse({ access_token: token, expires_in: 900, default_vehicle_id: null }, 200));
    await useAuth.getState().login('owner@example.test', 'test-password');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/auth/logout');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/v1/auth/login');
    expect(localStorage.getItem('rm-pending-logout')).toBeNull();
    expect(useAuth.getState().userId).toBe('user-new');
    useAuth.getState().clearSession();
  });

  it('keeps a pending sign-out when a sign-in is attempted while still unreachable', async () => {
    localStorage.setItem('rm-pending-logout', '1');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockClear();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(useAuth.getState().login('owner@example.test', 'test-password')).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    expect(localStorage.getItem('rm-pending-logout')).toBe('1');
    // Nothing reached the login endpoint.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/auth/logout');

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api.startOidc('/')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(localStorage.getItem('rm-pending-logout')).toBe('1');
  });

  it('never refreshes a session another tab signed out of', async () => {
    localStorage.setItem('rm-pending-logout', '1');
    api.setToken('stale-token');
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'expired' } }, 401));
    await expect(api.listVehicles()).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/v1/auth/refresh'))).toBe(false);
  });

  it('enters an offline session without an access token', () => {
    useAuth.getState().enterOfflineSession('user-1');
    const state = useAuth.getState();
    expect(state.offlineUserId).toBe('user-1');
    expect(state.accessToken).toBeNull();
    expect(state.isAuthenticated).toBe(false);
    expect(useServerReachability.getState().reachable).toBe(false);
    useAuth.getState().clearSession();
    expect(useAuth.getState().offlineUserId).toBeNull();
  });
});
