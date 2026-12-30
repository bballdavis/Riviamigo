import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useAuth, useChargingSummaryDetails, useOverviewRangeSummary } from '@riviamigo/hooks';

const FROM = '2026-06-01T07:00:00.000Z';
const TO = '2026-07-01T06:59:59.999Z';

const session = {
  session_id: 'charge-1',
  started_at: '2026-06-19T02:00:00Z',
  ended_at: null,
  location_name: 'Home',
};

const overviewBody = {
  drive_modes: [
    { drive_mode: 'all_purpose', trip_count: 2, distance_miles: 75, duration_seconds: 7200, distance_pct: 75 },
    { drive_mode: 'unknown', trip_count: 1, distance_miles: 25, duration_seconds: 1800, distance_pct: 25 },
  ],
  altitude: { lowest_m: -3, highest_m: 1450.5 },
  cabin: { lowest_c: 0, highest_c: 41, average_c: 21.5, covered_minutes: 640 },
  speed: { top_mph: null, average_mph: 40 },
  software: {
    current: { version: '2026.26', git_hash: null, installed_at: '2026-06-20T00:00:00Z', first_recorded: false },
    others: [{ version: '2026.22', git_hash: 'abc', installed_at: '2026-06-02T00:00:00Z', first_recorded: true }],
  },
};

const chargingBody = {
  max_charge_limit: { limit_pct: 85, session },
  current_charge_limit: { limit_pct: 70, reported_at: '2026-06-30T00:00:00Z' },
  charge_efficiency: {
    efficiency_pct: 90, delivered_kwh: 50, into_battery_kwh: 45, difference_kwh: 5, session_count: 3,
  },
  max_charge_rate: { rate_kw: 187.4, current_type: 'dc', session },
  sessions: {
    session_count: 4,
    energy_session_count: 3,
    empty_session_count: 1,
    total_energy_kwh: 60,
    average_kwh: 15,
    smallest: { energy_kwh: 0, session },
    largest: { energy_kwh: 40, session },
  },
};

function wrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function respondWith(body: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
}

describe('range summary hooks', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    api.setToken('test-token');
    useAuth.setState({ accessToken: 'test-token', isAuthenticated: true, isBootstrapping: false });
  });

  afterEach(() => {
    useAuth.setState({ accessToken: null, isAuthenticated: false });
  });

  it.each([
    ['overview', useOverviewRangeSummary],
    ['charging', useChargingSummaryDetails],
  ])('fetches nothing for %s until a popup asks', async (_group, useSummary) => {
    const fetchSpy = respondWith({});
    const { result, rerender } = renderHook(({ open }) => useSummary('vehicle-1', FROM, TO, open), {
      wrapper: wrapper(),
      initialProps: { open: false },
    });
    expect(result.current.fetchStatus).toBe('idle');
    expect(fetchSpy).not.toHaveBeenCalled();

    rerender({ open: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    rerender({ open: false });
    rerender({ open: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['overview', useOverviewRangeSummary],
    ['charging', useChargingSummaryDetails],
  ])('aborts a %s request nobody waits for any more', async (_group, useSummary) => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      signals.push(init?.signal);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const { rerender, unmount } = renderHook(({ from }) => useSummary('vehicle-1', from, TO, true), {
      wrapper: wrapper(),
      initialProps: { from: FROM },
    });
    await waitFor(() => expect(signals).toHaveLength(1));
    rerender({ from: '2025-06-01T07:00:00.000Z' });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, false]);
    unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('carries every Overview field through, for the page range', async () => {
    const fetchSpy = respondWith(overviewBody);
    const { result } = renderHook(() => useOverviewRangeSummary('vehicle-1', FROM, TO, true), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(overviewBody);
    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]), 'http://localhost');
    expect(url.pathname).toBe('/v1/dashboard/overview/vehicle-1/range-summary');
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: FROM, to: TO });
  });

  it('carries every charging field through, for a lifetime range', async () => {
    const fetchSpy = respondWith(chargingBody);
    const { result } = renderHook(() => useChargingSummaryDetails('vehicle-1', null, null, true), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(chargingBody);
    const url = new URL(String(fetchSpy.mock.calls[0]?.[0]), 'http://localhost');
    expect(url.pathname).toBe('/v1/charging/summary/details');
    expect(Object.fromEntries(url.searchParams)).toEqual({ vehicle_id: 'vehicle-1', lifetime: 'true' });
  });

  it('keeps missing values null rather than zero', async () => {
    respondWith({
      drive_modes: [], altitude: null, cabin: null, speed: null, software: { current: null, others: [] },
    });
    const overview = renderHook(() => useOverviewRangeSummary('vehicle-1', FROM, TO, true), { wrapper: wrapper() });
    await waitFor(() => expect(overview.result.current.isSuccess).toBe(true));
    expect(overview.result.current.data).toEqual({
      drive_modes: [], altitude: null, cabin: null, speed: null, software: { current: null, others: [] },
    });

    respondWith({
      max_charge_limit: null, current_charge_limit: null, charge_efficiency: null, max_charge_rate: null,
      sessions: { session_count: 0, energy_session_count: 0, empty_session_count: 0, total_energy_kwh: 0, average_kwh: null, smallest: null, largest: null },
    });
    const charging = renderHook(() => useChargingSummaryDetails('vehicle-1', FROM, TO, true), { wrapper: wrapper() });
    await waitFor(() => expect(charging.result.current.isSuccess).toBe(true));
    expect(charging.result.current.data).toEqual({
      max_charge_limit: null, current_charge_limit: null, charge_efficiency: null, max_charge_rate: null,
      sessions: { session_count: 0, energy_session_count: 0, empty_session_count: 0, total_energy_kwh: 0, average_kwh: null, smallest: null, largest: null },
    });
  });

  it('does not show one range or vehicle under another while it loads', async () => {
    respondWith(overviewBody);
    const { result, rerender } = renderHook(({ vehicle }) => useOverviewRangeSummary(vehicle, FROM, TO, true), {
      wrapper: wrapper(),
      initialProps: { vehicle: 'vehicle-1' },
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    rerender({ vehicle: 'vehicle-2' });
    expect(result.current.data).toBeUndefined();
  });
});
