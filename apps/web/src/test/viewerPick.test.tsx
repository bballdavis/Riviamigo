import * as React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('../../../../packages/hooks/src/api', () => ({
  api: { apiFetch, onAuthChange: () => () => undefined, isAuthenticated: () => true },
}));
vi.mock('../../../../packages/hooks/src/useAuthState', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuthReady: () => true,
}));

import { queryKeys } from '../../../../packages/hooks/src/queryKeys';
import { useViewerPick } from '../../../../packages/dashboards/src/widgets/chart/viewerPick';

/** Opens the chart in a new page: nothing is remembered but what the server returns. */
function openPage(authored: 'bar' | 'bar-line' = 'bar') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = renderHook(() => useViewerPick('view', 'efficiency-temperature', authored), {
    wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { ...page, saved: () => client.getQueryData(queryKeys.unitPreferences.current) };
}

describe('useViewerPick', () => {
  let saved: Record<string, unknown>;
  beforeEach(() => {
    saved = {};
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (method: string, _path: string, body?: { key: string; authored: string; value: string }) => {
      if (method === 'PUT' && body) saved = { ...saved, [body.key]: { authored: body.authored, value: body.value } };
      return { chart_picks: saved };
    });
  });

  it('keeps a pick across a page reload, until the default it was made over changes', async () => {
    const first = openPage();
    expect(first.result.current[0]).toBe('bar');
    act(() => first.result.current[1]('bar-line'));
    await waitFor(() => expect(first.result.current[0]).toBe('bar-line'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('PUT', '/v1/auth/preferences/chart-picks', {
      key: 'view:efficiency-temperature', authored: 'bar', value: 'bar-line',
    }));
    first.unmount();

    const reloaded = openPage();
    await waitFor(() => expect(reloaded.result.current[0]).toBe('bar-line'));
    reloaded.unmount();

    // The page's default changed since, so the pick no longer applies.
    saved = { 'view:efficiency-temperature': { authored: 'bar', value: 'bar' } };
    const changed = openPage('bar-line');
    await waitFor(() => expect(changed.saved()).toEqual({ chart_picks: saved }));
    expect(changed.result.current[0]).toBe('bar-line');
  });

  it('opens in the default for someone who never picked', async () => {
    const page = openPage('bar-line');
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(page.result.current[0]).toBe('bar-line');
  });
});
