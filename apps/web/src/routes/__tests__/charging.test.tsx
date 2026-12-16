import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

const vehicleMocks = vi.hoisted(() => ({
  vehicles: [{ id: 'v1', display_name: 'Forest R1S' }] as Array<Record<string, unknown>>,
}));

const preferenceMocks = vi.hoisted(() => ({
  isPending: false,
  dismissed: {} as Record<string, string>,
  dismiss: vi.fn(),
}));

vi.mock('@riviamigo/hooks', () => ({
  useAuth: () => ({ defaultVehicleId: 'v1', accessToken: 'tok' }),
  useMe: () => ({ data: { role: 'user' } }),
  useCurrentVehicleStatus: () => ({ data: null }),
  useVehicles: () => ({ data: vehicleMocks.vehicles }),
  useUserPreferences: () => ({
    isPending: preferenceMocks.isPending,
    data: preferenceMocks.isPending ? undefined : { dismissed_notices: preferenceMocks.dismissed },
  }),
  useDismissNotice: () => ({ mutate: preferenceMocks.dismiss }),
  dismissedNoticeKey: (notice: string, vehicleId: string) => `${notice}:${vehicleId}`,
  useResolvedVehicleSelection: () => ({
    authReady: true,
    effectiveVehicleId: 'v1',
    vehicleSelectionReady: true,
    vehicles: [{ id: 'v1', display_name: 'Forest R1S' }],
  }),
  useChargingSummary: () => ({
    data: {
      session_count: 1,
      total_energy_kwh: 50,
      total_cost_usd: 12,
      home_kwh: 20,
      away_kwh: 30,
      ac_kwh: 20,
      dc_kwh: 30,
      charging_cycles: 1,
      charging_efficiency_pct: 94,
      max_charge_rate_kw: 160,
      max_charge_limit_pct: 85,
      typed_session_count: 1,
      weekly: [],
    },
    isLoading: false,
  }),
  useChargeSessions: () => ({
    data: {
      items: [{
        id: 'c1',
        vehicle_id: 'v1',
        started_at: '2024-01-10T00:00:00Z',
        ended_at: '2024-01-10T01:00:00Z',
        location_name: 'Home',
        charger_type: 'ac_l2',
        energy_added_kwh: 50,
        duration_min: 60,
        soc_start: 20,
        soc_end: 80,
        peak_power_kw: 11,
        cost_usd: 12,
      }],
      total: 1,
      page: 1,
      per_page: 25,
    },
    isLoading: false,
  }),
  useChargeCurve: () => ({ data: [], isFetching: false }),
}));

vi.mock('../../components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/AuthGuard', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/NoVehicleState', () => ({ NoVehicleState: () => <div>connect vehicle</div> }));
vi.mock('../../lib/dates', () => ({
  DEFAULT_TIMEFRAME: { kind: 'preset', preset: '30d' },
  presetToRange: () => ({ from: new Date('2024-01-01'), to: new Date('2024-01-31') }),
  rangeToIso:    () => ({ from: '2024-01-01T00:00:00Z', to: '2024-01-31T23:59:59Z' }),
  getTimeframeRange: () => ({ from: new Date('2024-01-01'), to: new Date('2024-01-31') }),
  timeframeToQuery: () => ({ from: '2024-01-01T00:00:00Z', to: '2024-01-31T23:59:59Z' }),
  DEFAULT_PRESET: '30d',
  loadDashboardTimeframe: () => undefined,
  saveDashboardTimeframe: vi.fn(),
}));

const mockConfig = {
  schemaVersion: 1,
  id: '00000000-0000-0000-0000-000000000004',
  slug: 'charging',
  name: 'Charging',
  isDefault: true,
  isLocked: true,
  ownerId: null,
  controls: { dateRange: true },
  widgets: [],
};

vi.mock('@riviamigo/dashboards', () => ({
  dashboardKey: (config: { id?: string; slug?: string } | undefined, fallbackSlug: string) =>
    config ? `${config.id}:${config.slug}` : `pending:${fallbackSlug}`,
  findOwnedDashboardBySlug: (dashboards: Array<{ slug: string; ownerId: string | null }> | undefined, slug: string) =>
    dashboards?.find((dashboard) => dashboard.slug === slug && dashboard.ownerId != null),
  isSystemDefaultDashboard: (config: { isDefault: boolean; ownerId: string | null }) =>
    config.isDefault && !config.ownerId,
  materializeSystemDashboardDraft: (draft: object, saved: object) => ({ ...draft, ...saved }),
  materializeUserDashboardDraft: (draft: object, owned?: object | null) => ({
    ...draft,
    ...(owned ?? {}),
    isDefault: false,
    isLocked: false,
  }),
  DashboardRenderer: () => <div data-testid="dashboard-renderer" />,
  useDashboardBySlug: () => ({ data: mockConfig, isLoading: false }),
  useDashboardById: () => ({ data: undefined, isLoading: false }),
  useUpdateDashboard: () => ({ mutateAsync: vi.fn() }),
  useCreateDashboard: () => ({ mutateAsync: vi.fn() }),
  useCloneDashboard: () => ({ mutateAsync: vi.fn() }),
  useUpdateAdminDashboard: () => ({ mutateAsync: vi.fn() }),
  getDefaultBySlug: () => mockConfig,
  downloadDashboardYaml: vi.fn(),
  importDashboardYaml: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useQuery: () => ({ data: undefined }), useQueryClient: () => ({ invalidateQueries: vi.fn() }) };
});

import { ChargingDashboardPage } from '../../components/dashboard/ChargingDashboardPage';

describe('Charging dashboard page', () => {
  beforeEach(() => {
    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S' }];
    preferenceMocks.isPending = false;
    preferenceMocks.dismissed = {};
    preferenceMocks.dismiss.mockReset();
  });

  it('renders the page title', () => {
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByText('Charging')).toBeInTheDocument();
  });

  it('renders the modular dashboard renderer in view mode', () => {
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByTestId('dashboard-renderer')).toBeInTheDocument();
    expect(screen.queryByLabelText('Search charts')).not.toBeInTheDocument();
  });

  it('explains at the top what an Authorized Driver account cannot sync', () => {
    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S', rivian_access: 'driver' }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Connected with an Authorized Driver account');
    expect(note).toHaveTextContent('charging history');
    expect(
      note.compareDocumentPosition(screen.getByTestId('dashboard-renderer')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('asks whether the account is a driver’s when Rivian refused to say', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: null,
      rivian_access_refused: true,
      membership_role: 'owner',
    }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Is this an Authorized Driver account?');
    expect(screen.getByRole('button', { name: 'Open vehicle settings' })).toBeInTheDocument();
  });

  it('tells a viewer who can mark a driver account instead of linking to Settings', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: null,
      rivian_access_refused: true,
      membership_role: 'viewer',
    }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByRole('note')).toHaveTextContent('owner or a manager can turn on Authorized Driver');
    expect(screen.queryByRole('button', { name: 'Open vehicle settings' })).not.toBeInTheDocument();
  });

  it('shows the driver note, not the question, once a driver account is declared', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: 'driver',
      rivian_driver_declared: true,
      rivian_access_refused: true,
    }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByRole('note')).toHaveTextContent('Connected with an Authorized Driver account');
  });

  it('hides the question for good when the user chooses not to see it again', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: null,
      rivian_access_refused: true,
      membership_role: 'owner',
    }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t show again' }));
    expect(preferenceMocks.dismiss).toHaveBeenCalledWith('rivian-role-unknown:v1');
  });

  it('lets a viewer and a driver account hide their note too', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: null,
      rivian_access_refused: true,
      membership_role: 'viewer',
    }];
    const { unmount } = render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByRole('button', { name: 'Don’t show again' })).toBeInTheDocument();
    unmount();

    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S', rivian_access: 'driver' }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t show again' }));
    expect(preferenceMocks.dismiss).toHaveBeenCalledWith('rivian-driver-account:v1');
  });

  it('does not show a note the user hid for this vehicle', () => {
    vehicleMocks.vehicles = [{
      id: 'v1',
      display_name: 'Forest R1S',
      rivian_access: null,
      rivian_access_refused: true,
      membership_role: 'owner',
    }];
    preferenceMocks.dismissed = { 'rivian-role-unknown:v1': '2026-12-16T05:00:00Z' };
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('still shows the driver note after only the question was hidden', () => {
    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S', rivian_access: 'driver' }];
    preferenceMocks.dismissed = { 'rivian-role-unknown:v1': '2026-12-16T05:00:00Z' };
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.getByRole('note')).toHaveTextContent('Connected with an Authorized Driver account');
  });

  it('shows no note until the user’s preferences have loaded', () => {
    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S', rivian_access: 'driver' }];
    preferenceMocks.isPending = true;
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('shows no account note for an owner account', () => {
    vehicleMocks.vehicles = [{ id: 'v1', display_name: 'Forest R1S', rivian_access: 'owner' }];
    render(<ChargingDashboardPage navKey="charging" slug="charging" title="Charging" />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
