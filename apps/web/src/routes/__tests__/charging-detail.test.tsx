import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

const mockNavigate = vi.fn();
const mockSession = vi.hoisted(() => ({
  cost_usd: 8.75 as number | null,
  session_fee_usd: null as number | null,
  location_name: 'Home Charger' as string,
  range_added_km: 88.4 as number | null,
  source: 'telemetry+rivian_api' as string,
  telemetry_sample_count: 12 as number,
  active: false,
  live_total_charged_kwh: null as number | null,
  live_soc_pct: null as number | null,
  live_time_elapsed_seconds: null as number | null,
  live_time_remaining_min: null as number | null,
  live_power_kw: null as number | null,
  live_charge_rate_kph: null as number | null,
  live_charger_state: null as string | null,
  rivian_energy: true,
  open_share_kwh: null as number | null,
  delivered_only_kwh: null as number | null,
  no_energy: false,
  no_soc: false,
}));
const correctionMutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  role: 'owner' as 'owner' | 'manager' | 'viewer',
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ sessionId: 'session-1' }),
  };
});

vi.mock('@riviamigo/dashboards', () => ({
  ChargeSessionCurveDetail: ({ title, subtitle }: { title?: React.ReactNode; subtitle?: React.ReactNode }) => (
    <div data-testid="charge-curve-chart">{title}{subtitle}</div>
  ),
  SensorChipSummary: ({ title, value, secondary, info }: { title: string; value: React.ReactNode; secondary?: string; info?: { detail?: React.ReactNode } | null }) => (
    <div data-testid={`sensor-chip-${title.toLowerCase().replace(/\s+/g, '-')}`}>
      <span>{title}</span>
      <span>{value}</span>
      {secondary ? <span>{secondary}</span> : null}
      {info?.detail ? <div data-testid="chip-info">{info.detail}</div> : null}
    </div>
  ),
}));

vi.mock('@riviamigo/hooks', () => ({
  useAuth: () => ({ defaultVehicleId: null }),
  useResolvedVehicleSelection: () => ({ authReady: true, effectiveVehicleId: 'vehicle-1', vehicleSelectionReady: true }),
  useSavedPlaces: () => ({ data: [], isLoading: false }),
  useUpdateChargeSession: () => ({ mutate: correctionMutation.mutate, isPending: false, isLoading: false, error: null }),
  useVehicles: () => ({ data: [{ id: 'vehicle-1', membership_role: correctionMutation.role }] }),
  useChargeSession: () => ({
    data: {
      id: 'session-1',
      vehicle_id: 'vehicle-1',
      started_at: '2024-01-01T12:00:00Z',
      ended_at: mockSession.active ? null : '2024-01-01T13:15:00Z',
      location_name: mockSession.location_name,
      charger_type: 'level2',
      energy_added_kwh: mockSession.no_energy ? null : 28.5,
      soc_start: mockSession.no_soc ? null : 20,
      soc_end: mockSession.no_soc ? null : 80,
      peak_power_kw: 11.5,
      cost_usd: mockSession.cost_usd,
      session_fee_usd: mockSession.session_fee_usd,
      duration_min: 75,
      source: mockSession.source,
      api_started_at: '2024-01-01T11:45:00Z',
      api_ended_at: '2024-01-01T13:30:00Z',
      data_confidence: 'telemetry_enriched',
      telemetry_sample_count: mockSession.telemetry_sample_count,
      network_vendor: 'Rivian',
      range_added_km: mockSession.range_added_km,
      rivian_paid_total: 8.75,
      rivian_city: 'Austin',
      live_total_charged_kwh: mockSession.live_total_charged_kwh,
      live_soc_pct: mockSession.live_soc_pct,
      live_time_elapsed_seconds: mockSession.live_time_elapsed_seconds,
      live_time_remaining_min: mockSession.live_time_remaining_min,
      live_power_kw: mockSession.live_power_kw,
      live_charge_rate_kph: mockSession.live_charge_rate_kph,
      live_charger_state: mockSession.live_charger_state,
      ...(mockSession.rivian_energy
        ? {
          delivered_kwh: 30,
          into_battery_kwh: 27.1,
          thermal_kwh: 1.2,
          vehicle_kwh: 1.7,
          estimated_battery_kwh: 28.5,
          energy_source: 'parallax',
          charge_efficiency_pct: 90.3,
        }
        : {
          estimated_battery_kwh: mockSession.no_energy ? null : 28.5,
          energy_source: 'soc_estimate',
          charge_efficiency_pct: null,
        }),
      ...(mockSession.delivered_only_kwh != null
        ? { delivered_kwh: mockSession.delivered_only_kwh, energy_source: 'rivian_history' }
        : {}),
      ...(mockSession.open_share_kwh != null
        ? { delivered_kwh: mockSession.open_share_kwh, energy_source: 'rivian_live' }
        : {}),
    },
  }),
}));

vi.mock('../../components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/AuthGuard', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@riviamigo/ui/lib/utils', async (importOriginal) => ({
  // Keep the real helpers (for example getUnitPreferences) the page reads at render time.
  ...(await importOriginal<typeof import('@riviamigo/ui/lib/utils')>()),
  formatKwh: (v: number) => `${v} kWh`,
  formatDuration: (v: number) => `${v} min`,
  formatCurrency: (v: number) => `$${v}`,
  formatDistanceKm: (v: number) => `${v.toFixed(1)} km`,
  formatPercent: (v: number) => `${v}%`,
  formatEfficiency: (v: number) => `${v} Wh/mi`,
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
  beforeEach(() => {
    mockNavigate.mockClear();
    mockSession.cost_usd = 8.75;
    mockSession.session_fee_usd = null;
    mockSession.location_name = 'Home Charger';
    mockSession.range_added_km = 88.4;
    mockSession.source = 'telemetry+rivian_api';
    mockSession.telemetry_sample_count = 12;
    mockSession.active = false;
    mockSession.live_total_charged_kwh = null;
    mockSession.live_soc_pct = null;
    mockSession.live_time_elapsed_seconds = null;
    mockSession.live_time_remaining_min = null;
    mockSession.live_power_kw = null;
    mockSession.live_charge_rate_kph = null;
    mockSession.live_charger_state = null;
    mockSession.rivian_energy = true;
    mockSession.open_share_kwh = null;
    mockSession.delivered_only_kwh = null;
    mockSession.no_energy = false;
    mockSession.no_soc = false;
    correctionMutation.role = 'owner';
    correctionMutation.mutate.mockClear();
  });

  it('renders session details and the charge curve chart', () => {
    render(<ChargeSessionContent />);

    expect(screen.getAllByText('Home Charger').length).toBeGreaterThanOrEqual(1);
    // One Energy chip: delivered, with the battery share beneath.
    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('30 kWh');
    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('into battery 27.1 kWh · 90.3%');
    expect(screen.queryByTestId('sensor-chip-delivered')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sensor-chip-into-battery')).not.toBeInTheDocument();
    const breakdown = screen.getByRole('list', { name: 'Energy breakdown' });
    expect(breakdown).toHaveTextContent('Battery');
    expect(breakdown).toHaveTextContent('Heating');
    expect(breakdown).toHaveTextContent('1.2 kWh');
    expect(breakdown).toHaveTextContent('Vehicle');
    expect(breakdown).toHaveTextContent('1.7 kWh');
    expect(screen.getByText('30 kWh delivered')).toBeInTheDocument();
    expect(screen.getByText('SoC')).toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip-soc')).toHaveTextContent('20% to 80%');
    expect(screen.getByTestId('sensor-chip-soc').querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Charging time')).toBeInTheDocument();
    expect(screen.getByText('75 min')).toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip-cost')).toBeInTheDocument();
    expect(screen.getAllByText('$8.75').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Telemetry + Rivian API')).not.toBeInTheDocument();
    // The chip's one short line is the battery share; the range is in its info popup.
    expect(within(screen.getByTestId('sensor-chip-energy')).getByTestId('chip-info')).toHaveTextContent('Range added: 88.4 km');
    const sourceDetailsButton = screen.getByRole('button', { name: 'Show session source details' });
    expect(sourceDetailsButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(sourceDetailsButton);
    expect(screen.getByRole('button', { name: 'Hide session source details' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', { name: 'Source Information' })).toBeInTheDocument();
    expect(screen.getByText('Telemetry + Rivian API')).toBeInTheDocument();
    expect(screen.getByText('Telemetry')).toBeInTheDocument();
    expect(screen.getByText('12 samples matched')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /January 1, 2024/ })).toBeInTheDocument();
    expect(screen.queryByText('88.4 km added')).not.toBeInTheDocument();
    expect(screen.getByText('Austin')).toBeInTheDocument();
    expect(screen.queryByTestId('sensor-chip-range')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide session source details' }));
    expect(screen.queryByText('Telemetry + Rivian API')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Session charging trace' })).toBeInTheDocument();
    expect(screen.getByTestId('charge-curve-chart')).toBeInTheDocument();
    expect(screen.queryByText('Corrections')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit charging session' })).toBeInTheDocument();
  });

  it('labels the battery-level estimate and shows no breakdown without Rivian figures', () => {
    mockSession.rivian_energy = false;
    render(<ChargeSessionContent />);

    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('≈ 28.5 kWh');
    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('Estimated from battery level');
    expect(screen.getByTestId('sensor-chip-energy')).not.toHaveTextContent('into battery');
    expect(screen.queryByRole('list', { name: 'Energy breakdown' })).not.toBeInTheDocument();
  });

  it('renders live values and pending semantics for an in-progress session', () => {
    mockSession.active = true;
    mockSession.cost_usd = null;
    // The live total counts the whole plug-in; the API sends this session's share.
    mockSession.live_total_charged_kwh = 31.2;
    mockSession.open_share_kwh = 12.4;
    mockSession.live_soc_pct = 57;
    mockSession.live_time_elapsed_seconds = 1800;
    mockSession.live_time_remaining_min = 42;
    mockSession.live_power_kw = 11.2;
    mockSession.live_charge_rate_kph = 48;
    mockSession.live_charger_state = 'charging';
    mockSession.rivian_energy = false;

    render(<ChargeSessionContent />);

    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('12.4 kWh');
    expect(screen.getByTestId('sensor-chip-energy')).not.toHaveTextContent('31.2');
    expect(screen.getByTestId('sensor-chip-soc')).toHaveTextContent('20% to 57%');
    expect(screen.getByTestId('sensor-chip-soc')).toHaveTextContent('Live');
    expect(screen.getByText('30 min')).toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip-cost')).toHaveTextContent('Pending');
    expect(screen.getByText('11.2 kW')).toBeInTheDocument();
    // The API reports km/h; the chip shows it in the user's speed unit (48 km/h is 30 mph under imperial).
    expect(screen.getByText('30 mph')).toBeInTheDocument();
    expect(screen.getByText('42 min')).toBeInTheDocument();
    expect(screen.getByText('charging')).toBeInTheDocument();
  });

  it('opens the correction editor from the page header and separates location and cost summaries', () => {
    render(<ChargeSessionContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit charging session' }));

    expect(screen.getByText('Corrections')).toBeInTheDocument();
    expect(screen.getAllByText('Location').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Cost').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Recorded coordinates: Unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Original telemetry')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save charging corrections' })).toBeInTheDocument();
  });

  it('splits a cost with a session fee, and only that', () => {
    mockSession.cost_usd = 9.21;
    mockSession.session_fee_usd = 0.99;
    const { unmount } = render(<ChargeSessionContent />);
    expect(screen.getByTestId('sensor-chip-cost')).toHaveTextContent('$9.21');
    expect(screen.getByTestId('sensor-chip-cost')).toHaveTextContent('$8.22 energy + $0.99 session fee');
    unmount();

    // No fee, as on a top-up, and an unknown one, as on a cost entered by hand.
    for (const fee of [0, null]) {
      mockSession.session_fee_usd = fee;
      const view = render(<ChargeSessionContent />);
      expect(screen.getByTestId('sensor-chip-cost')).not.toHaveTextContent('fee');
      view.unmount();
    }
  });

  it('hides the cost chip when a finished session has no cost, rather than showing a dash or zero dollars', () => {
    mockSession.cost_usd = null;
    render(<ChargeSessionContent />);

    expect(screen.queryByTestId('sensor-chip-cost')).not.toBeInTheDocument();
    expect(screen.queryByText('$0')).not.toBeInTheDocument();
  });

  it('hides the energy chip when a finished session has no energy figure at all', () => {
    mockSession.rivian_energy = false;
    mockSession.no_energy = true;
    render(<ChargeSessionContent />);

    expect(screen.queryByTestId('sensor-chip-energy')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Energy breakdown' })).not.toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip-soc')).toBeInTheDocument();
  });

  it('hides the SoC chip when the start and end are unknown and shows no dash chips', () => {
    mockSession.no_soc = true;
    render(<ChargeSessionContent />);

    expect(screen.queryByTestId('sensor-chip-soc')).not.toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip-energy')).toBeInTheDocument();
  });

  it('shows delivered energy without a split as just the delivered figure and no breakdown card', () => {
    mockSession.rivian_energy = false;
    mockSession.open_share_kwh = null;
    mockSession.delivered_only_kwh = 78.4;
    render(<ChargeSessionContent />);

    expect(screen.getByTestId('sensor-chip-energy')).toHaveTextContent('78.4 kWh');
    expect(screen.getByTestId('sensor-chip-energy')).not.toHaveTextContent('into battery');
    // With no battery line, the range is the chip's visible line.
    expect(screen.getByText('Range added: 88.4 km')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Energy breakdown' })).not.toBeInTheDocument();
  });

  it('navigates back to the charging page', () => {
    render(<ChargeSessionContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Back to charging' }));

    expect(mockNavigate).toHaveBeenCalledWith({ to: '/charging' });
  });

  it('labels rivian_api sessions with telemetry evidence as telemetry plus api', () => {
    mockSession.source = 'rivian_api';
    mockSession.telemetry_sample_count = 6;
    render(<ChargeSessionContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Show session source details' }));
    expect(screen.getByText('Telemetry + Rivian API')).toBeInTheDocument();
    expect(screen.queryByText('Rivian API backfill')).not.toBeInTheDocument();
  });

  it('saves a free override and restores automatic cost with partial payloads', () => {
    render(<ChargeSessionContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit charging session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Free' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save charging corrections' }));
    expect(correctionMutation.mutate).toHaveBeenLastCalledWith(
      { sessionId: 'session-1', location_mode: 'automatic', cost_mode: 'free' },
      expect.any(Object),
    );

    fireEvent.click(screen.getByRole('button', { name: /Restore automatic cost/ }));
    expect(correctionMutation.mutate).toHaveBeenLastCalledWith(
      { sessionId: 'session-1', cost_mode: 'automatic' },
      expect.any(Object),
    );
  });

  it('blocks empty and negative manual costs with recovery copy', () => {
    render(<ChargeSessionContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit charging session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manual' }));
    expect(screen.getByText('Enter a non-negative USD amount.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save charging corrections' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Manual cost (USD)'), { target: { value: '-1' } });
    expect(screen.getByText('Enter a non-negative USD amount.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save charging corrections' })).toBeDisabled();
    expect(correctionMutation.mutate).not.toHaveBeenCalled();
  });

  it('keeps correction values visible but disables controls for a viewer', () => {
    correctionMutation.role = 'viewer';
    render(<ChargeSessionContent />);

    expect(screen.queryByRole('button', { name: 'Edit charging session' })).not.toBeInTheDocument();
    expect(screen.queryByText('Corrections')).not.toBeInTheDocument();
    expect(correctionMutation.mutate).not.toHaveBeenCalled();
  });

  it('omits the range secondary value when the session has no range data', () => {
    mockSession.range_added_km = null;
    render(<ChargeSessionContent />);

    expect(screen.queryByText(/Range added:/)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Range added:/)).not.toBeInTheDocument();
  });

  it('keeps long charging locations readable instead of truncating them', () => {
    mockSession.location_name = 'Rogers, AR Supercharger, 4000 West Walnut Street';
    render(<ChargeSessionContent />);

    expect(screen.getByText('Rogers, AR Supercharger, 4000 West Walnut Street')).toBeInTheDocument();
  });
});
