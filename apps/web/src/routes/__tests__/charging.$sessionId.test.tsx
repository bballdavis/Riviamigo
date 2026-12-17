import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect } from 'vitest';

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

const mockNavigate = vi.fn();
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ sessionId: 'session-xyz' }),
  };
});

vi.mock('@riviamigo/hooks', () => ({
  useAuth: () => ({ defaultVehicleId: null }),
  useResolvedVehicleSelection: () => ({ authReady: true, effectiveVehicleId: 'v1', vehicleSelectionReady: true }),
  useChargeSession: () => ({
    data: {
      id: 'session-xyz',
      started_at: '2024-03-15T10:30:00Z',
      energy_added_kwh: 45.2,
      soc_start: 20,
      soc_end: 90,
      cost_usd: 12.50,
      location_name: 'Home',
      duration_min: 90,
      source: 'telemetry',
      telemetry_sample_count: 0,
      charger_type: 'ac',
    },
  }),
  useChargeCurve: () => ({ data: [], isLoading: false }),
  useSavedPlaces: () => ({ data: [], isLoading: false }),
  useUpdateChargeSession: () => ({ mutate: vi.fn(), isPending: false, isLoading: false, error: null }),
  useVehicles: () => ({ data: [{ id: 'v1', membership_role: 'owner' }] }),
}));

vi.mock('@riviamigo/dashboards', () => ({
  ChargeSessionCurveDetail: () => <div data-testid="dashboard-chart-widget" />,
  SensorChipSummary: ({ title, value, secondary }: { title: string; value: React.ReactNode; secondary?: string }) => (
    <div data-testid={`sensor-chip-${title.toLowerCase().replace(/\s+/g, '-')}`}>
      <span>{title}</span>
      <span>{value}</span>
      {secondary ? <span>{secondary}</span> : null}
    </div>
  ),
}));

vi.mock('../../components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/AuthGuard', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/NoVehicleState', () => ({
  NoVehicleState: ({ title }: { title?: string }) => <div data-testid="no-vehicle">{title ?? 'No vehicle'}</div>,
}));
vi.mock('@riviamigo/ui/lib/utils', async (importOriginal) => ({
  // Keep the real helpers (for example getUnitPreferences) the page reads at render time.
  ...(await importOriginal<typeof import('@riviamigo/ui/lib/utils')>()),
  formatKwh: (v: number) => `${v} kWh`,
  formatCurrency: (v: number) => `$${v.toFixed(2)}`,
  formatDistanceKm: (v: number) => `${v.toFixed(1)} km`,
  formatPercent: (v: number) => `${v}%`,
  formatDuration: (v: number) => `${v} min`,
}));
vi.mock('lucide-react', () => ({
  ArrowLeft: () => <svg data-testid="icon-arrow-left" />,
  ArrowRight: () => <svg data-testid="icon-arrow-right" />,
  Info: () => <svg data-testid="icon-info" />,
  MapPin: () => <svg data-testid="icon-map-pin" />,
  Edit2: () => <svg data-testid="icon-edit" />,
  RadioTower: () => <svg data-testid="icon-radio" />,
  Receipt: () => <svg data-testid="icon-receipt" />,
  Route: () => <svg data-testid="icon-route" />,
  Zap: () => <svg data-testid="icon-zap" />,
  RotateCcw: () => <svg data-testid="icon-restore" />,
  Save: () => <svg data-testid="icon-save" />,
}));

import { ChargeSessionContent } from '../charging.$sessionId';

describe('ChargeSessionContent', () => {
  it('renders the charge curve chart widget', () => {
    render(<ChargeSessionContent />);
    expect(screen.getByTestId('dashboard-chart-widget')).toBeInTheDocument();
  });

  it('renders session stat values', () => {
    render(<ChargeSessionContent />);
    // Without Rivian's figures the only number is the battery-level estimate;
    // this session has no end yet, so delivered energy is still pending.
    expect(screen.getByTestId('sensor-chip-delivered')).toHaveTextContent('Pending');
    expect(screen.getByTestId('sensor-chip-into-battery')).toHaveTextContent('≈ 45.2 kWh');
    expect(screen.getByTestId('sensor-chip-into-battery')).toHaveTextContent('Estimated from battery level');
    expect(screen.queryByRole('list', { name: 'Energy breakdown' })).not.toBeInTheDocument();
    expect(screen.getByText('$12.50')).toBeInTheDocument();
  });

  it('renders the SoC range as start to end', () => {
    render(<ChargeSessionContent />);
    expect(screen.getByTestId('sensor-chip-soc')).toHaveTextContent('20% to 90%');
  });

  it('renders source telemetry and network facts for telemetry sessions', () => {
    render(<ChargeSessionContent />);
    fireEvent.click(screen.getByRole('button', { name: 'Show session source details' }));
    expect(screen.getByText('Source')).toBeInTheDocument();
    expect(screen.getByText('Live telemetry')).toBeInTheDocument();
    expect(screen.getByText('Telemetry')).toBeInTheDocument();
    expect(screen.getByText('No telemetry samples matched')).toBeInTheDocument();
    expect(screen.getAllByText('Network').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Home').length).toBeGreaterThanOrEqual(1);
  });

  it('renders the charge curve widget container', () => {
    render(<ChargeSessionContent />);
    expect(screen.getByTestId('dashboard-chart-widget')).toBeInTheDocument();
  });

  it('renders Back button', () => {
    render(<ChargeSessionContent />);
    expect(screen.getByRole('button', { name: /back to charging/i })).toBeInTheDocument();
  });

  it('navigates to /charging when Back is clicked', () => {
    render(<ChargeSessionContent />);
    fireEvent.click(screen.getByRole('button', { name: /back to charging/i }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/charging' });
  });
});



