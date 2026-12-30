import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useCloneChart, useCreateChart, useEffectiveCharts, useSetChartEnabled, useSetChartPlacements } from '@riviamigo/hooks';

function wrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

vi.mock('../../../../packages/hooks/src/useAuthState', () => ({ useAuthReady: () => true }));

describe('saved copies of a renamed chart', () => {
  it('shows the current name, and keeps a name someone wrote', async () => {
    vi.spyOn(api, 'apiFetch').mockResolvedValue([
      { id: '1', slug: 'cost-per-mile', name: 'Cost per Mile', config: {} },
      { id: '2', slug: 'cost-per-mile', name: 'Fuel money', config: {} },
      { id: '3', slug: 'my-copy', name: 'Cost per Mile', config: {} },
    ]);
    const { result } = renderHook(() => useEffectiveCharts('trips'), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(result.current.data!.map((chart) => chart.name))
      .toEqual(['Energy Cost per Mile', 'Fuel money', 'Cost per Mile']);
  });
});

describe('charts placed on Overview', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('lists charts saved with the dashboard slug along with the overview ones, in slug order', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(async (_method, path) => (
      path.endsWith('dashboard_slug=overview')
        ? [{ id: '2', slug: 'b', name: 'B', config: {} }, { id: '3', slug: 'c', name: 'C', config: {} }]
        : [{ id: '1', slug: 'a', name: 'A', config: {} }, { id: '3', slug: 'c', name: 'C', config: {} }]
    ));
    const { result } = renderHook(() => useEffectiveCharts('overview'), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(result.current.data!.map((chart) => chart.slug)).toEqual(['a', 'b', 'c']);
    expect(apiFetch).toHaveBeenCalledWith('GET', '/v1/charts/effective?dashboard_slug=dashboard');
  });

  it('still lists the overview charts when the older spelling cannot be loaded', async () => {
    vi.spyOn(api, 'apiFetch').mockImplementation(async (_method, path) => {
      if (path.endsWith('dashboard_slug=dashboard')) throw new Error('500');
      return [{ id: '2', slug: 'b', name: 'B', config: {} }];
    });
    const { result } = renderHook(() => useEffectiveCharts('overview'), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.data?.map((chart) => chart.slug)).toEqual(['b']));
  });

  it('writes the overview placement when a chart is saved with the dashboard slug', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockResolvedValue({});
    const { result } = renderHook(() => ({ create: useCreateChart(), place: useSetChartPlacements() }), { wrapper: wrapper() });
    const placements = [{ dashboardSlug: 'dashboard' }, { dashboardSlug: 'overview' }, { dashboardSlug: 'trips' }];
    const saved = [{ dashboardSlug: 'overview' }, { dashboardSlug: 'trips' }];

    await act(async () => {
      await result.current.create.mutateAsync({ slug: 'x', name: 'X', config: { placements } as never });
      await result.current.place.mutateAsync({ id: 'chart-1', placements });
    });

    expect(apiFetch).toHaveBeenCalledWith('POST', '/v1/charts', expect.objectContaining({ config: { placements: saved } }));
    expect(apiFetch).toHaveBeenCalledWith('PATCH', '/v1/charts/chart-1/placements', { placements: saved });
  });
});

describe('chart mutation API wiring', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('patches enabled state through the existing owner-writable chart route', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockResolvedValue({});
    const { result } = renderHook(() => useSetChartEnabled(), { wrapper: wrapper() });

    await act(async () => {
      await result.current.mutateAsync({ id: 'chart-1', isEnabled: false });
    });

    expect(apiFetch).toHaveBeenCalledWith('PATCH', '/v1/charts/chart-1', {
      isEnabled: false,
    });
  });

  it('sends the requested duplicate slug and name to the clone route', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockResolvedValue({});
    const { result } = renderHook(() => useCloneChart(), { wrapper: wrapper() });

    await act(async () => {
      await result.current.mutateAsync({
        id: 'chart-1',
        slug: 'efficiency-copy',
        name: 'Efficiency Copy',
      });
    });

    expect(apiFetch).toHaveBeenCalledWith('POST', '/v1/charts/chart-1/clone', {
      slug: 'efficiency-copy',
      name: 'Efficiency Copy',
    });
  });
});
