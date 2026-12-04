import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getUnitPreferences, setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';
import { UNIT_PREFERENCES_OWNER_KEY } from '../hooks/useAccountUnitPreferences';

const imperial: UnitPreferences = {
  mode: 'imperial', distance_unit: 'miles', speed_unit: 'mph', temperature_unit: 'fahrenheit',
  pressure_unit: 'psi', altitude_unit: 'feet', place_radius_unit: 'feet', efficiency_display: 'distance_per_energy',
};
const metric: UnitPreferences = {
  ...imperial, mode: 'metric', distance_unit: 'kilometers', speed_unit: 'kmh', temperature_unit: 'celsius',
  pressure_unit: 'kpa', altitude_unit: 'meters', place_radius_unit: 'meters',
};

const mocks = vi.hoisted(() => ({
  getUnitPreferences: vi.fn(),
  auth: { accessToken: 'token' as string | null, userId: 'user-1', offlineUserId: null as string | null },
}));

vi.mock('@tanstack/react-router', () => ({
  createRootRouteWithContext: () => (options: Record<string, unknown>) => ({ options }),
  Outlet: () => <div data-testid="outlet" />,
}));
vi.mock('@riviamigo/hooks', () => ({
  api: { getUnitPreferences: mocks.getUnitPreferences, getAppTimezone: vi.fn(async () => ({ timezone: 'UTC' })) },
  themeClient: { getPreferences: vi.fn(async () => null) },
  queryKeys: {
    unitPreferences: { current: ['unit-preferences'] },
    appTimezone: { current: ['app-timezone'] },
    themePreferences: { forUser: (id: string) => ['theme', id] },
  },
  useAuth: (selector: (state: typeof mocks.auth) => unknown) => selector(mocks.auth),
  useAuthReady: () => true,
}));
vi.mock('@riviamigo/ui/lib/theme', () => ({
  resolveThemeRuntimeResponse: () => ({ preferences: null, resolvedTheme: null }),
  ThemeRuntimeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { rootRoute } from '../routes/__root';

const Root = (rootRoute as unknown as { options: { component: React.ComponentType } }).options.component;

function renderRoot(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(<QueryClientProvider client={client}><Root /></QueryClientProvider>);
  return { ...view, client, rerenderRoot: () => view.rerender(<QueryClientProvider client={client}><Root /></QueryClientProvider>) };
}

describe('account unit preferences', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setUnitPreferences(imperial, { suppressEvent: true });
    window.localStorage.setItem(UNIT_PREFERENCES_OWNER_KEY, 'user-1');
    mocks.getUnitPreferences.mockReset();
    mocks.auth.accessToken = 'token';
    mocks.auth.userId = 'user-1';
    mocks.auth.offlineUserId = null;
  });

  it('applies the account units on sign-in without opening Settings', async () => {
    mocks.getUnitPreferences.mockResolvedValue({ units: metric });
    const changed = vi.fn();
    window.addEventListener('rm-units-change', changed);
    renderRoot();
    await waitFor(() => expect(getUnitPreferences().distance_unit).toBe('kilometers'));
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('rm-units-change', changed);
  });

  it('does not announce a change when the device already matches', async () => {
    mocks.getUnitPreferences.mockResolvedValue({ units: imperial });
    const changed = vi.fn();
    window.addEventListener('rm-units-change', changed);
    renderRoot();
    await waitFor(() => expect(mocks.getUnitPreferences).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener('rm-units-change', changed);
  });

  it('keeps the efficiency toggle on this device across reloads', async () => {
    setUnitPreferences({ ...imperial, efficiency_display: 'energy_per_distance' }, { suppressEvent: true });
    // Outside Custom mode the server always reports distance per energy.
    mocks.getUnitPreferences.mockResolvedValue({ units: imperial });
    renderRoot();
    await waitFor(() => expect(mocks.getUnitPreferences).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getUnitPreferences().efficiency_display).toBe('energy_per_distance');
  });

  it("takes the account's efficiency display when the device first loads the account", async () => {
    window.localStorage.removeItem(UNIT_PREFERENCES_OWNER_KEY);
    mocks.getUnitPreferences.mockResolvedValue({
      units: { ...imperial, mode: 'custom', efficiency_display: 'energy_per_distance' },
    });
    renderRoot();
    await waitFor(() => expect(getUnitPreferences().efficiency_display).toBe('energy_per_distance'));
    expect(window.localStorage.getItem(UNIT_PREFERENCES_OWNER_KEY)).toBe('user-1');
  });

  it('does not fetch while signed out', async () => {
    mocks.auth.accessToken = null;
    renderRoot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.getUnitPreferences).not.toHaveBeenCalled();
  });

  it("drops the previous account's units on a switch and applies the new account's", async () => {
    setUnitPreferences(metric, { suppressEvent: true });
    let resolveUnits: (value: { units: UnitPreferences }) => void = () => undefined;
    mocks.getUnitPreferences.mockReturnValueOnce(new Promise((resolve) => { resolveUnits = resolve; }));
    mocks.auth.userId = 'user-2';
    renderRoot();
    // Before user-2's units arrive, user-1's metric choice is no longer shown.
    expect(getUnitPreferences().distance_unit).toBe('miles');
    expect(window.localStorage.getItem(UNIT_PREFERENCES_OWNER_KEY)).toBeNull();
    resolveUnits({ units: { ...imperial, mode: 'custom', temperature_unit: 'celsius' } });
    await waitFor(() => expect(getUnitPreferences().temperature_unit).toBe('celsius'));
    expect(window.localStorage.getItem(UNIT_PREFERENCES_OWNER_KEY)).toBe('user-2');
  });

  it('swaps units when the signed-in account changes while the app is open', async () => {
    mocks.getUnitPreferences.mockResolvedValueOnce({ units: imperial });
    const { client, rerenderRoot } = renderRoot();
    await waitFor(() => expect(mocks.getUnitPreferences).toHaveBeenCalledTimes(1));

    mocks.getUnitPreferences.mockResolvedValueOnce({ units: metric });
    mocks.auth.userId = 'user-2';
    // AuthGuard clears the previous account's query cache on a switch.
    client.clear();
    rerenderRoot();
    await waitFor(() => expect(getUnitPreferences().distance_unit).toBe('kilometers'));
    expect(window.localStorage.getItem(UNIT_PREFERENCES_OWNER_KEY)).toBe('user-2');
  });

  it("keeps the saved account's units while browsing offline", async () => {
    setUnitPreferences(metric, { suppressEvent: true });
    mocks.auth.accessToken = null;
    mocks.auth.userId = null as unknown as string;
    mocks.auth.offlineUserId = 'user-1';
    renderRoot();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.getUnitPreferences).not.toHaveBeenCalled();
    expect(getUnitPreferences().distance_unit).toBe('kilometers');
  });
});
