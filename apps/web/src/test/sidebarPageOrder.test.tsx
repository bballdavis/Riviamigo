import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useAuth, useSidebarPageOrder } from '@riviamigo/hooks';

/** One session: every page mounts its own sidebar on the same query client. */
function session() {
  const queryClient = new QueryClient();
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe('holding the sidebar back for its page order', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    api.setToken('test-token');
    useAuth.setState({ accessToken: 'test-token', isAuthenticated: true, isBootstrapping: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    useAuth.setState({ accessToken: null, isAuthenticated: false });
  });

  it('gives up on a request that hangs, and does not hide the next page for it', () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const wrapper = session();
    const first = renderHook(() => useSidebarPageOrder(), { wrapper });
    expect(first.result.current.pending).toBe(true);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(first.result.current.pending).toBe(false);
    first.unmount();
    expect(renderHook(() => useSidebarPageOrder(), { wrapper }).result.current.pending).toBe(false);
  });

  it('does not hide the next page after a request that failed', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 500 }));
    const wrapper = session();
    const first = renderHook(() => useSidebarPageOrder(), { wrapper });
    await waitFor(() => expect(first.result.current.isError).toBe(true));
    first.unmount();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    expect(renderHook(() => useSidebarPageOrder(), { wrapper }).result.current.pending).toBe(false);
  });
});
