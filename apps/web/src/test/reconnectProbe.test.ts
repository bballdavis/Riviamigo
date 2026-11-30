import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportServerReachable, reportServerUnreachable, useAuth, useServerReachability } from '@riviamigo/hooks';
import { queryClient } from '../queryClient';
import { RETRY_CONNECTION_EVENT, startReconnectProbe } from '../components/layout/reconnectProbe';

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('reconnect probe', () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    reportServerReachable();
    useAuth.setState({ offlineUserId: null });
    useServerReachability.setState({ gatewaySignInRequired: false });
    sessionStorage.clear();
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
    reportServerReachable();
  });

  it('refetches failed queries once a reachable probe flips the server back to reachable', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 200));
    dispose = startReconnectProbe();

    reportServerUnreachable();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(useServerReachability.getState().reachable).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    // Reachable again: the loop stops instead of probing forever.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('backs off while the server stays unreachable and retries at once on request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    dispose = startReconnectProbe();
    reportServerUnreachable();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event(RETRY_CONNECTION_EVENT));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('resumes an offline session when the server answers', async () => {
    const resume = vi.fn().mockResolvedValue('resumed');
    useAuth.setState({ resumeSessionOutcome: resume });
    vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 200));
    dispose = startReconnectProbe();

    useAuth.setState({ offlineUserId: 'user-1' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('asks a live session to sign in to the gateway instead of reloading over unsaved work', async () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('sign in', { status: 403 }));
    dispose = startReconnectProbe();
    reportServerUnreachable();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(reload).not.toHaveBeenCalled();
    expect(useServerReachability.getState().gatewaySignInRequired).toBe(true);
  });

  it('reloads read-only offline browsing once for a gateway sign-in, then waits instead of looping', async () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('sign in', { status: 403 }));
    dispose = startReconnectProbe();
    useAuth.setState({ offlineUserId: 'user-1' });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event(RETRY_CONNECTION_EVENT));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps backing off when the server answers but the session cannot resume yet', async () => {
    const resume = vi.fn().mockResolvedValue('unreachable');
    useAuth.setState({ resumeSessionOutcome: resume });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 200));
    dispose = startReconnectProbe();
    useAuth.setState({ offlineUserId: 'user-1' });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
