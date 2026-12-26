import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, queryKeys, useUpdateTripsView } from '@riviamigo/hooks';

function setup(preferences: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.unitPreferences.current, preferences);
  const { result } = renderHook(() => useUpdateTripsView(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { result, saved: () => client.getQueryData(queryKeys.unitPreferences.current) };
}

describe('useUpdateTripsView', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the pick at once and sends it to the account', async () => {
    let answer = (_value: unknown) => {};
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise((resolve) => { answer = resolve; }) as never);
    const { result, saved } = setup({ map_style: 'liberty', trips_view: 'charts' });
    act(() => result.current.mutate('map'));
    await waitFor(() => expect(saved()).toEqual({ map_style: 'liberty', trips_view: 'map' }));
    expect(apiFetch).toHaveBeenCalledWith('PUT', '/v1/auth/preferences/trips-view', { trips_view: 'map' });
    act(() => answer({ trips_view: 'map' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it('puts the saved view back when the server refuses', async () => {
    vi.spyOn(api, 'apiFetch').mockRejectedValue(new Error('no'));
    const { result, saved } = setup({ trips_view: 'charts' });
    act(() => result.current.mutate('map'));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(saved()).toEqual({ trips_view: 'charts' });
  });

  it('sends quick picks one after another, so the last one stands', async () => {
    const answers: Array<(value: unknown) => void> = [];
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }) as never);
    const { result } = setup({ trips_view: 'charts' });
    act(() => {
      result.current.mutate('map');
      result.current.mutate('charts');
    });
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await act(async () => answers[0]!({}));
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    expect(apiFetch.mock.lastCall?.[2]).toEqual({ trips_view: 'charts' });
  });
});
