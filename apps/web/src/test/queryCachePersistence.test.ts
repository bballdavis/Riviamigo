import { MutationObserver, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportServerReachable, reportServerUnreachable, useAuth } from '@riviamigo/hooks';
import {
  clearQueryCacheForUser,
  hasUsableQueryCacheForUser,
  hydrateQueryCacheForUser,
  persistedQueryCacheExpiresAt,
  queryClient,
} from '../queryClient';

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

const KEY = ['dashboards', 'slug', 'charging'];
const signIn = (userId: string) => useAuth.setState({ accessToken: token(userId), isAuthenticated: true, userId, offlineUserId: null });
const storedName = () => {
  const stored = JSON.parse(localStorage.getItem('rm-query-cache-v2-user-a')!) as {
    state: { queries: Array<{ queryKey: unknown[]; state: { data: { name: string } } }> };
  };
  return stored.state.queries.find((query) => query.queryKey[1] === 'slug')?.state.data.name;
};

/** Leaves a copy in storage the way another tab would, and nothing in this tab. */
function storeFromAnotherTab(name: string) {
  queryClient.setQueryData(KEY, { name });
  window.dispatchEvent(new Event('beforeunload'));
  queryClient.clear();
}

function openPage(answer: () => Promise<{ name: string }>) {
  const fetcher = vi.fn(answer);
  const observer = new QueryObserver(queryClient, { queryKey: KEY, queryFn: fetcher, staleTime: 60 * 60 * 1000, retry: false });
  return { fetcher, observer, close: observer.subscribe(() => undefined) };
}

describe('dashboards shared between tabs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    reportServerReachable();
    signIn('user-a');
  });

  afterEach(() => {
    vi.useRealTimers();
    clearQueryCacheForUser('user-a');
    useAuth.setState({ accessToken: null, isAuthenticated: false, userId: null, offlineUserId: null });
  });

  it('shows the stored layout at once and checks the server once per page load', async () => {
    storeFromAnotherTab('stored');
    hydrateQueryCacheForUser('user-a');
    const first = openPage(() => Promise.resolve({ name: 'server' }));
    expect(first.observer.getCurrentResult().data).toEqual({ name: 'stored' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(first.observer.getCurrentResult().data).toEqual({ name: 'server' });
    expect(first.fetcher).toHaveBeenCalledTimes(1);
    first.close();

    // Each page in the app mounts its own guard, which reads storage again.
    hydrateQueryCacheForUser('user-a');
    const second = openPage(() => Promise.resolve({ name: 'again' }));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(second.fetcher).not.toHaveBeenCalled();
    second.close();
  });

  it('never stores an older layout over a newer one, on unload or on its delayed save', async () => {
    queryClient.setQueryData(KEY, { name: 'old' }, { updatedAt: Date.now() - 1_000 });
    const mine = queryClient.getQueryData(KEY);
    queryClient.setQueryData(KEY, { name: 'new' });
    window.dispatchEvent(new Event('beforeunload'));
    queryClient.removeQueries({ queryKey: KEY });
    queryClient.setQueryData(KEY, mine, { updatedAt: Date.now() - 1_000 });

    window.dispatchEvent(new Event('beforeunload'));
    expect(storedName()).toBe('new');
    await triggerSave();
    expect(storedName()).toBe('new');

    queryClient.setQueryData(KEY, { name: 'newest' }, { updatedAt: Date.now() + 1_000 });
    window.dispatchEvent(new Event('beforeunload'));
    expect(storedName()).toBe('newest');
  });

  it.each([
    [500, 'stored'],
    [404, undefined],
  ])('after a check fails with %s, storage holds %s', async (status, expected) => {
    storeFromAnotherTab('stored');
    hydrateQueryCacheForUser('user-a');
    const page = openPage(() => Promise.reject(Object.assign(new Error('failed'), { status })));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(page.observer.getCurrentResult()).toMatchObject({ isError: true, data: { name: 'stored' } });
    await triggerSave();
    expect(storedName()).toBe(expected);
    page.close();
  });

  describe('messages', () => {
    const channels: FakeChannel[] = [];
    class FakeChannel {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      sent: unknown[] = [];
      closed = false;
      constructor() { channels.push(this); }
      postMessage(data: unknown) { this.sent.push(data); }
      close() { this.closed = true; }
    }
    const save = () => new MutationObserver(queryClient, {
      mutationFn: () => Promise.resolve({ name: 'secret layout' }),
      meta: { dashboardsChanged: true },
    }).mutate();

    beforeEach(() => {
      clearQueryCacheForUser('user-a');
      channels.length = 0;
      vi.stubGlobal('BroadcastChannel', FakeChannel);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('announces a change with the account only, and a refetch says nothing back', async () => {
      hydrateQueryCacheForUser('user-a');
      hydrateQueryCacheForUser('user-a');
      expect(channels).toHaveLength(1);
      await save();
      expect(channels[0]!.sent).toEqual([{ userId: 'user-a' }]);

      const page = openPage(() => Promise.resolve({ name: 'server' }));
      await vi.advanceTimersByTimeAsync(100);
      channels[0]!.onmessage?.({ data: { userId: 'user-a' } });
      await vi.advanceTimersByTimeAsync(100);
      expect(page.fetcher).toHaveBeenCalledTimes(2);
      expect(channels[0]!.sent).toHaveLength(1);
      page.close();
    });

    it('ignores other accounts and malformed messages, and stops at sign-out', async () => {
      hydrateQueryCacheForUser('user-a');
      const page = openPage(() => Promise.resolve({ name: 'server' }));
      await vi.advanceTimersByTimeAsync(100);
      for (const data of [{ userId: 'user-b' }, null, 'x']) channels[0]!.onmessage?.({ data });
      await vi.advanceTimersByTimeAsync(100);
      expect(page.fetcher).toHaveBeenCalledTimes(1);
      page.close();

      useAuth.getState().clearSession();
      expect(channels[0]!.closed).toBe(true);
      await save();
      expect(channels[0]!.sent).toEqual([]);
    });

    it('saves normally in a browser without BroadcastChannel', async () => {
      vi.stubGlobal('BroadcastChannel', undefined);
      hydrateQueryCacheForUser('user-a');
      await expect(save()).resolves.toEqual({ name: 'secret layout' });
    });
  });
});
