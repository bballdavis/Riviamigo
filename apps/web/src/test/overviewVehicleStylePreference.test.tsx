import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, queryKeys, useUpdateOverviewVehicleStyle } from '@riviamigo/hooks';

function setup(preferences: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.unitPreferences.current, preferences);
  const { result } = renderHook(() => useUpdateOverviewVehicleStyle(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { result, saved: () => client.getQueryData(queryKeys.unitPreferences.current) };
}

describe('useUpdateOverviewVehicleStyle', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the pick at once and sends it to the account', async () => {
    let answer = (_value: unknown) => {};
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise((resolve) => { answer = resolve; }) as never);
    const { result, saved } = setup({ map_style: 'liberty', overview_vehicle_style: 'chips' });
    act(() => result.current.mutate('labels'));
    await waitFor(() => expect(saved()).toEqual({ map_style: 'liberty', overview_vehicle_style: 'labels' }));
    expect(apiFetch).toHaveBeenCalledWith('PUT', '/v1/auth/preferences/overview-vehicle-style', { overview_vehicle_style: 'labels' });
    act(() => answer({ overview_vehicle_style: 'labels' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('puts the saved style back when the server refuses', async () => {
    vi.spyOn(api, 'apiFetch').mockRejectedValue(new Error('no'));
    const { result, saved } = setup({ overview_vehicle_style: 'chips' });
    act(() => result.current.mutate('labels'));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(saved()).toEqual({ overview_vehicle_style: 'chips' });
  });

  it('sends quick picks one after another, so the last one stands', async () => {
    const answers: Array<(value: unknown) => void> = [];
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }) as never);
    const { result } = setup({ overview_vehicle_style: 'chips' });
    act(() => {
      result.current.mutate('labels');
      result.current.mutate('chips');
    });
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await act(async () => answers[0]!({}));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    expect(apiFetch.mock.lastCall?.[2]).toEqual({ overview_vehicle_style: 'chips' });
  });
});
