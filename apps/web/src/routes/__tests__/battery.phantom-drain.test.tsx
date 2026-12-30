import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockParkedTotals = vi.hoisted(() => ({ kwh: 2.4, rangeKm: 8 }));
const mockParkedExtra = vi.hoisted(() => ({ windows: [] as Array<{ window: '8h' | '24h'; source_at?: string; total_kwh?: number }> }));

const mockLayouts = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const mockPeriods = vi.hoisted(() => ({ extra: [] as Array<Record<string, unknown>> }));

const mockCollector = vi.hoisted(() => ({
  running: true,
}));

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  const period = {
    period_start: '2026-05-01T08:00:00Z',
    period_end: '2026-05-01T20:00:00Z',
    duration_hours: 12,
    sleep_share_pct: 0.92,
    state_coverage_pct: 0.97,
    soc_start: 68,
    soc_end: 62,
    soc_lost_pct: 6,
    drain_pct_per_hour: 0.5,
    range_start_mi: 270,
    range_end_mi: 244,
    range_lost_mi: 26,
    range_lost_per_hour_mi: 2.2,
    energy_drained_kwh: 4.8,
    avg_power_w: 400,
    has_reduced_range: false,
    validation_status: 'validated',
    validation_reason: null,
    sample_count: 12,
    start_sample_at: '2026-05-01T08:05:00Z',
    end_sample_at: '2026-05-01T19:55:00Z',
    movement_detected: false,
    overlaps_trip: false,
    overlaps_charge: false,
  };

  return {
    ...actual,
    useAuth: (selector?: (state: object) => unknown) => {
      const state = { userId: 'user-1', defaultVehicleId: 'vehicle-1', activeVehicleId: 'vehicle-1', setActiveVehicleId: vi.fn() };
      return selector ? selector(state) : state;
    },
    useResolvedVehicleSelection: () => ({
      authReady: true,
      effectiveVehicleId: 'vehicle-1',
      vehicleSelectionReady: true,
      vehicles: [{ id: 'vehicle-1', display_name: 'Demo R1T', model: 'R1T' }],
    }),
    useVehicles: () => ({ data: [{ id: 'vehicle-1', display_name: 'Demo R1T', model: 'R1T' }] }),
    useMe: () => ({ data: { role: 'user' } }),
    useUserPreferences: () => ({ data: { table_layouts: mockLayouts.current }, fetchStatus: 'idle' }),
    useVehicleHealth: () => ({
      data: {
        vehicle_id: 'vehicle-1',
        extended_telemetry: {
          collector: mockCollector.running ? { running: true } : { running: false },
        },
      },
    }),
    usePhantomDrainPeriods: () => ({ data: { vehicle_id: 'vehicle-1', periods: [period, ...mockPeriods.extra.map((extra) => ({ ...period, ...extra }))] }, isLoading: false }),
    useParkedEnergy: () => {
      const sinceParked = {
          window: 'since_parked',
          source_at: '2026-05-01T20:00:00Z',
          received_at: new Date().toISOString(),
          parked_started_at: '2026-05-01T08:00:00Z',
          duration_minutes: 720,
          total_kwh: mockParkedTotals.kwh,
          vehicle_systems_kwh: 1.2,
          outlets_kwh: 0,
          climate_kwh: 0.8,
          gear_guard_kwh: 0.4,
          total_range_impact_km: mockParkedTotals.rangeKm,
          vehicle_systems_range_impact_km: 4,
          outlets_range_impact_km: 0,
          climate_range_impact_km: 3,
          gear_guard_range_impact_km: 1,
      };
      return {
        data: {
          vehicle_id: 'vehicle-1',
          generated_at: '2026-05-01T20:00:00Z',
          source: 'rivian_reported',
          samples: [
            sinceParked,
            // The server saves the start of the window as the parked time of these two.
            ...mockParkedExtra.windows.map((extra) => ({ ...sinceParked, parked_started_at: '2026-04-30T23:00:00Z', ...extra })),
          ],
        },
        isLoading: false,
      };
    },
  };
});

vi.mock('@riviamigo/dashboards', async () => ({
  ...(await import('../../../../../packages/dashboards/src/tables/useTableView')),
  ...(await import('../../../../../packages/dashboards/src/widgets/table/chartBarFilter')),
  ...(await import('../../../../../packages/dashboards/src/widgets/table/BarFilterChip')),
  dashboardKey: (config: { id?: string; slug?: string } | undefined, fallbackSlug: string) =>
    config ? `${config.id}:${config.slug}` : `pending:${fallbackSlug}`,
  findOwnedDashboardBySlug: () => undefined,
  isSystemDefaultDashboard: (config: { isDefault: boolean; ownerId: string | null }) =>
    config.isDefault && !config.ownerId,
  materializeSystemDashboardDraft: (draft: object, saved: object) => ({ ...draft, ...saved }),
  materializeUserDashboardDraft: (draft: object, owned?: object | null) => ({
    ...draft,
    ...(owned ?? {}),
    isDefault: false,
    isLocked: false,
  }),
  SensorChipSummary: ({ title, value, secondary, dataAccent, valueColor }: { title: string; value: string; secondary?: string; dataAccent?: string; valueColor?: string }) => (
    <div data-testid="sensor-chip-summary" data-accent={dataAccent} data-value-color={valueColor}>
      <div>{title}</div>
      <div>{value}</div>
      {secondary ? <div>{secondary}</div> : null}
    </div>
  ),
  DashboardChartWidget: ({ instance }: { instance: { options?: { chartId?: string; chartIds?: string[]; showPicker?: boolean } } }) => (
    <div
      data-testid="phantom-drain-chart-widget"
      data-chart-id={instance.options?.chartId}
      data-chart-ids={instance.options?.chartIds?.join('|')}
      data-show-picker={String(instance.options?.showPicker)}
    />
  ),
  DashboardRenderer: () => <div data-testid="dashboard-renderer" />,
  getDefaultBySlug: () => ({
    schemaVersion: 2,
    id: 'dashboard',
    slug: 'battery',
    name: 'Battery',
    isDefault: true,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets: [],
  }),
  useDashboardBySlug: () => ({
    data: {
      schemaVersion: 2,
      id: 'dashboard',
      slug: 'battery',
      name: 'Battery',
      isDefault: true,
      isLocked: false,
      ownerId: null,
      controls: { dateRange: true },
      widgets: [],
    },
    isLoading: false,
  }),
  useDashboardById: () => ({ data: undefined, isLoading: false, isError: false }),
  useUpdateDashboard: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateDashboard: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateAdminDashboard: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    getQueryData: vi.fn(),
    refetchQueries: vi.fn(),
    invalidateQueries: vi.fn(),
  }),
}));

vi.mock('../../components/layout/AppLayout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../components/layout/AuthGuard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../components/layout/NoVehicleState', () => ({
  NoVehicleState: () => <div>No vehicle</div>,
}));

vi.mock('../../lib/dates', () => ({
  DEFAULT_TIMEFRAME: { kind: 'preset', preset: '30d' },
  DEFAULT_PRESET: '30d',
  presetToRange: () => ({ from: new Date('2026-05-01T00:00:00Z'), to: new Date('2026-05-31T23:59:59Z') }),
  rangeToIso: () => ({ from: '2026-05-01T00:00:00Z', to: '2026-05-31T23:59:59Z' }),
  getTimeframeRange: () => ({ from: new Date('2026-05-01T00:00:00Z'), to: new Date('2026-05-31T23:59:59Z') }),
  timeframeToQuery: () => ({ from: '2026-05-01T00:00:00Z', to: '2026-05-31T23:59:59Z' }),
  loadDashboardTimeframe: () => undefined,
  saveDashboardTimeframe: vi.fn(),
}));

import { BatteryPhantomDrainPage } from '../../components/dashboard/BatteryPhantomDrainPage';

afterEach(() => {
  mockLayouts.current = {};
  mockPeriods.extra = [];
  mockCollector.running = true;
  mockParkedTotals.kwh = 2.4;
  mockParkedTotals.rangeKm = 8;
  mockParkedExtra.windows = [];
  localStorage.clear();
});

describe('BatteryPhantomDrainPage', () => {
  it('renders the shared chart above unified table controls', async () => {
    render(<BatteryPhantomDrainPage navKey="battery.phantom-drain" slug="battery" title="Phantom Drain" />);

    const chart = screen.getByTestId('phantom-drain-chart-widget');
    const tableSearch = screen.getByPlaceholderText('Search periods');
    expect(chart).toHaveAttribute('data-chart-id', 'phantom-drain');
    expect(chart).toHaveAttribute('data-show-picker', 'true');
    expect(chart.compareDocumentPosition(tableSearch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('phantom-drain-periods-table')).not.toHaveClass('bg-bg-elevated');
    expect(screen.getByText('Parked Energy')).toBeInTheDocument();
    expect(screen.getByText('Rivian reported')).toBeInTheDocument();
    expect(screen.getByText('Riviamigo battery-change estimate')).toBeInTheDocument();
    expect(screen.getByTestId('parked-energy-metrics')).toHaveClass('grid', 'sm:grid-cols-3');

    expect(screen.getByPlaceholderText('Search periods')).toBeInTheDocument();
    expect(screen.getByText('Rows')).toBeInTheDocument();
    expect(screen.getByText('Avg sleep')).toBeInTheDocument();
    expect(screen.getByText('Max drain rate')).toBeInTheDocument();
    expect(screen.getByText('Drain / h')).toBeInTheDocument();
    expect(screen.getAllByTestId('sensor-chip-summary').map((card) => card.getAttribute('data-accent'))).toEqual([
      'series-02',
      'series-03',
      'series-01',
      'series-04',
    ]);
    expect(screen.getAllByTestId('sensor-chip-summary').map((card) => card.getAttribute('data-value-color'))).toEqual([
      'data',
      'data',
      'data',
      'data',
    ]);

    await waitFor(() => expect(
      screen.getByText((content) => content.includes('68') && content.includes('62'))
    ).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText('Search periods'), { target: { value: '999' } });
    expect(await screen.findByText('No matching phantom drain periods')).toBeInTheDocument();
  });

  it('sorts every period, not just the page on screen', () => {
    // 20 more periods, the largest losses at the end of the API's order.
    mockPeriods.extra = Array.from({ length: 20 }, (_, index) => ({
      period_start: new Date(Date.UTC(2026, 3, 28 - index)).toISOString(),
      energy_drained_kwh: index === 7 ? null : 10 + index,
    }));
    render(<BatteryPhantomDrainPage navKey="battery.phantom-drain" slug="battery" title="Phantom Drain" />);
    const energies = () => {
      const table = within(screen.getByRole('table'));
      const column = table.getAllByRole('columnheader').findIndex((header) => header.textContent === 'kWh');
      return table.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[column]?.textContent);
    };

    fireEvent.click(within(screen.getByRole('table')).getByRole('columnheader', { name: 'kWh' }));
    const first = energies();
    expect(first).toHaveLength(15);
    expect(first[0]).toBe('29.0 kWh');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const second = energies();
    expect(second).toHaveLength(6);
    const values = [...first, ...second].map((text) => Number.parseFloat(text ?? ''));
    expect(values.at(-1)).toBeNaN();
    expect(values.slice(0, -1)).toEqual([...values.slice(0, -1)].sort((left, right) => right - left));

    // Reversing goes back to page 1, and the period without a figure stays last.
    fireEvent.click(within(screen.getByRole('table')).getByRole('columnheader', { name: 'kWh' }));
    expect(screen.getByText('Page 1 of 2 | 21 periods')).toBeInTheDocument();
    expect(energies()[0]).toBe('4.8 kWh');
  });

  it('shows the saved columns, order and default sort', () => {
    mockLayouts.current = {
      'phantom-drain-periods': {
        columns: [{ id: 'energy_drained_kwh', visible: true }, { id: 'period_start', visible: true }, { id: 'has_reduced_range', visible: true }, { id: 'duration_hours', visible: false }],
        sort: { column_id: 'energy_drained_kwh', desc: false },
      },
    };
    render(<BatteryPhantomDrainPage navKey="battery.phantom-drain" slug="battery" title="Phantom Drain" />);
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader');
    expect(headers.slice(0, 2).map((header) => header.textContent)).toEqual(['kWh', 'Start']);
    expect(headers.map((header) => header.textContent)).not.toContain('Dur');
    expect(headers[0]).toHaveAttribute('aria-sort', 'ascending');
  });

  const titleRow = () => screen.getByRole('button', { name: /Parked Energy/ });
  const openPage = () => render(<BatteryPhantomDrainPage navKey="battery.phantom-drain" slug="battery" title="Phantom Drain" />);

  it('starts closed when nothing was used, and the title row opens and closes it', () => {
    mockParkedTotals.kwh = 0;
    mockParkedTotals.rangeKm = 0;

    openPage();

    expect(titleRow()).toHaveAttribute('aria-expanded', 'false');
    expect(titleRow()).toHaveTextContent('Nothing used since parked');
    expect(screen.queryByTestId('parked-energy-metrics')).not.toBeInTheDocument();

    fireEvent.click(titleRow());
    expect(titleRow()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('parked-energy-metrics')).toBeInTheDocument();

    fireEvent.click(titleRow());
    expect(screen.queryByTestId('parked-energy-metrics')).not.toBeInTheDocument();
  });

  it('starts open when energy was used, can be closed, and remembers that', () => {
    const first = openPage();

    expect(titleRow()).toHaveAttribute('aria-expanded', 'true');
    expect(titleRow().querySelector('button')).toBeNull();
    fireEvent.click(titleRow());
    expect(titleRow()).toHaveAttribute('aria-expanded', 'false');
    expect(titleRow()).toHaveTextContent('2.40 kWh used since parked');
    expect(localStorage.getItem('rm-parked-energy-open:user-1')).toBe('false');

    first.unmount();
    openPage();
    expect(titleRow()).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the panel open and the parked time the same when the window changes', () => {
    mockParkedExtra.windows = [{ window: '8h', total_kwh: 0 }, { window: '24h', source_at: '2026-05-01T21:00:00Z' }];
    openPage();
    const parkedSince = () => screen.getByText(/^Updated /).textContent?.split('Parked since ')[1];
    const sinceParked = parkedSince();
    expect(sinceParked).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '8 hours' }));
    expect(titleRow()).toHaveAttribute('aria-expanded', 'true');
    expect(parkedSince()).toBe(sinceParked);
    expect(localStorage.getItem('rm-parked-energy-open:user-1')).toBeNull();

    // This reading arrived without a matching since-parked one, so the time is unknown.
    fireEvent.click(screen.getByRole('button', { name: '24 hours' }));
    expect(parkedSince()).toBeUndefined();
  });

  it('hides the Parked Energy panel when the Parallax collector is not running', () => {
    mockCollector.running = false;

    render(<BatteryPhantomDrainPage navKey="battery.phantom-drain" slug="battery" title="Phantom Drain" />);

    expect(screen.queryByTestId('parked-energy-panel')).not.toBeInTheDocument();
    expect(screen.getByText('Riviamigo battery-change estimate')).toBeInTheDocument();
  });
});
