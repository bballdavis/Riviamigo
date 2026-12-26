/** The Trips view of one visit, through the page shell that keeps it. */
import React from 'react';
import { render as baseRender, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WidgetInstance } from '@riviamigo/dashboards';
import { mergeUnitPreferences } from '@riviamigo/ui/lib/utils';

const mocks = vi.hoisted(() => ({ save: vi.fn(), userId: 'user-a', mounts: vi.fn() }));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const empty = { data: undefined, isLoading: false, isFetching: false, isError: false };
  const vehicles = [{ id: 'vehicle-1', display_name: 'Demo R1T', model: 'R1T' }];
  const preferences = { data: { trips_view: 'map' }, isFetching: false, isStale: false };
  const charts = { data: [{ slug: 'daily-driving', name: 'Daily Driving', isEnabled: true }], isError: false };
  return {
    ...(await importOriginal<typeof import('@riviamigo/hooks')>()),
    useAuth: () => ({ userId: mocks.userId, defaultVehicleId: 'vehicle-1', setActiveVehicleId: vi.fn() }),
    useMe: () => ({ data: { user_id: mocks.userId, role: 'user' } }),
    useResolvedVehicleSelection: () => ({
      authReady: true,
      effectiveVehicleId: 'vehicle-1',
      vehicleSelectionReady: true,
      vehicles,
    }),
    useUserPreferences: () => preferences,
    useUpdateTripsView: () => ({ mutate: mocks.save }),
    useEffectiveCharts: () => charts,
    useMetricBatch: () => empty,
    useCurrentVehicleStatus: () => empty,
    useBatteryHealth: () => empty,
    useChargingSummary: () => empty,
    useEfficiencySummary: () => empty,
  };
});

vi.mock('@riviamigo/dashboards', async (importOriginal) => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  const missing = () => ({ data: undefined, isLoading: false, isError: false });
  return {
    ...(await importOriginal<typeof import('@riviamigo/dashboards')>()),
    useDashboardBySlug: missing,
    useDashboardById: missing,
    useUpdateDashboard: mutation,
    useUpdateAdminDashboard: mutation,
    useCreateDashboard: mutation,
  };
});

// Cards reduced to their link and the toggle a Charts section heads itself with.
vi.mock('../../../../packages/dashboards/src/WidgetHost', async () => {
  const { ChartLinkResolver } = await import('../../../../packages/dashboards/src/widgets/chart/chartLinks');
  const { ChartSectionHeaderSlotContext } = await import('../../../../packages/dashboards/src/widgets/chart/chartSectionHeaderSlot');
  return {
    WidgetHost: ({ instance }: { instance: WidgetInstance }) => {
      React.useEffect(() => { mocks.mounts(instance.id); }, [instance.id]);
      const header = React.useContext(ChartSectionHeaderSlotContext);
      return (
        <>
          {header?.leading}
          <ChartLinkResolver instance={instance}>
            {(link) => (link ? <button type="button" onClick={link.activate}>{link.label}</button> : null)}
          </ChartLinkResolver>
        </>
      );
    },
  };
});

vi.mock('../components/layout/AppLayout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { DashboardPageShell } from '../components/dashboard/DashboardPageShell';

const Trips = () => <DashboardPageShell navKey="trips" slug="trips" title="Trips" showEfficiencyDisplayToggle />;
const MILES_CARD_ID = 'd5000005-0000-0000-0000-000000000001';

function render(ui: React.ReactElement) {
  const client = new QueryClient();
  return baseRender(ui, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function expectView(name: 'Charts' | 'Map') {
  const toggle = screen.getByRole('group', { name: 'Trips view' });
  expect(within(toggle).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
}

/** Saved on Map, switched to the charts for this visit by the Miles Driven card. */
async function followMilesDriven() {
  expectView('Map');
  await userEvent.click(screen.getByRole('button', { name: 'Show Daily Driving chart in Trip Charts' }));
  expectView('Charts');
}

describe('the Trips view of a visit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.userId = 'user-a';
    mergeUnitPreferences({ mode: 'imperial', efficiency_display: 'distance_per_energy' });
    localStorage.setItem('rm-show-dashboard-edit-button:user-a', 'true');
  });

  it('outlives the efficiency display button', async () => {
    render(<Trips />);
    await followMilesDriven();
    const mounted = () => mocks.mounts.mock.calls.filter(([id]) => id === MILES_CARD_ID).length;
    const before = mounted();
    await userEvent.click(screen.getByRole('button', { name: /^Toggle efficiency units/ }));
    // The dashboard did start over, which is what used to lose the view.
    expect(mounted()).toBe(before + 1);
    expectView('Charts');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('outlives edit mode', async () => {
    render(<Trips />);
    await followMilesDriven();
    await userEvent.click(screen.getByRole('button', { name: 'Edit dashboard' }));
    await waitFor(() => expect(document.querySelectorAll('[data-widget-frame="edit"]')).toHaveLength(7));
    expect(screen.queryByRole('group', { name: 'Trips view' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Discard dashboard changes' }));
    expectView('Charts');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('ends when the person leaves the page', async () => {
    const page = render(<Trips />);
    await followMilesDriven();
    page.unmount();
    render(<Trips />);
    expectView('Map');
  });

  it('ends when the account changes', async () => {
    const page = render(<Trips />);
    await followMilesDriven();
    mocks.userId = 'user-b';
    page.rerender(<Trips />);
    expectView('Map');
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
