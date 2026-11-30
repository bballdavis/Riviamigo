import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportServerReachable, reportServerUnreachable, useAuth } from '@riviamigo/hooks';
import { hasUsableQueryCacheForUser, persistedQueryCacheExpiresAt, queryClient } from '../queryClient';

const token = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

async function triggerSave() {
  queryClient.setQueryData(['vehicles'], [{ id: `v-${Math.random()}` }]);
  await vi.advanceTimersByTimeAsync(1_000);
}

describe('saved query cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    reportServerReachable();
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuth.setState({ accessToken: null, isAuthenticated: false, userId: null, offlineUserId: null });
    queryClient.clear();
    reportServerReachable();
  });

  it('saves for the in-memory signed-in account, not the persisted one', async () => {
    useAuth.setState({ accessToken: token('user-a'), isAuthenticated: true, userId: 'user-a', offlineUserId: null });
    // Another tab signed in as someone else and rewrote the persisted id.
    localStorage.setItem('rm-auth', JSON.stringify({ state: { userId: 'user-b' }, version: 0 }));
    await triggerSave();
    expect(hasUsableQueryCacheForUser('user-a')).toBe(true);
    expect(localStorage.getItem('rm-query-cache-v2-user-b')).toBeNull();
  });

  it('never re-saves during offline browsing or an outage, so the 24-hour limit holds', async () => {
    useAuth.setState({ accessToken: token('user-a'), isAuthenticated: true, userId: 'user-a', offlineUserId: null });
    await triggerSave();
    const expiresAt = persistedQueryCacheExpiresAt('user-a');
    expect(expiresAt).not.toBeNull();

    await vi.advanceTimersByTimeAsync(60_000);
    reportServerUnreachable();
    await triggerSave();
    expect(persistedQueryCacheExpiresAt('user-a')).toBe(expiresAt);

    reportServerReachable();
    useAuth.setState({ accessToken: null, isAuthenticated: false, offlineUserId: 'user-a' });
    await triggerSave();
    expect(persistedQueryCacheExpiresAt('user-a')).toBe(expiresAt);
  });
});
