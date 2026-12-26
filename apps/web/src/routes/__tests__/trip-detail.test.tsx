import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { vi, describe, it, expect } from 'vitest';

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

vi.mock('@riviamigo/ui/hooks', () => ({
  useDocumentTheme: () => false,
  useDocumentPalette: () => 'classic',
}));

const mapHarness = vi.hoisted(() => ({
  tracks: [] as Array<Array<{ lat: number; lng: number }>>,
  tripOverrides: {} as Record<string, unknown>,
}));

const mockNavigate = vi.fn();
const mockUpdateAssignments = vi.fn(async () => undefined);
const mockCorrect = vi.fn();

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ tripId: 'trip-1' }),
  };
});

vi.mock('@riviamigo/ui/charts', () => ({
  DEFAULT_CURVE_SMOOTHING: 0.2,
  DEFAULT_CHART_TIME_FILTER: '15m',
  DEFAULT_SPRITE_TIME_FILTER: '24h',
  getChartColor: () => '#fff',
  TripMapChart: ({ track }: { track: Array<{ lat: number; lng: number }> }) => {
    mapHarness.tracks.push(track);
    return <div data-testid="trip-map-chart" />;
  },
  RichTimeSeriesChart: () => <div data-testid="trip-drive-chart" />,
  CHART_COLORS: {
    accent: '#fff', success: '#fff', sky: '#fff', emerald: '#fff', warning: '#fff', teal: '#fff',
  },
  SpeedHistogramChart: () => <div data-testid="speed-histogram-chart" />,
}));

vi.mock('@riviamigo/hooks', () => ({
  useBasemapConfig: () => ({ data: undefined, isLoading: false }),
  useVehicleDrivers: () => ({ data: [{ id: 'd1', name: 'Alex', label: 'Alex' }, { id: 'd2', name: null, label: 'Driver 2' }] }),
  useCorrectTripDriveData: () => ({ isPending: false, isError: false, mutate: mockCorrect }),
  useUserPreferences: () => ({ data: { map_style: 'follow-theme' } }),
  useAuth: () => ({ defaultVehicleId: null }),
  useResolvedVehicleSelection: () => ({ authReady: true, effectiveVehicleId: 'vehicle-1', vehicleSelectionReady: true, vehicles: [{ id: 'vehicle-1', membership_role: 'owner' }] }),
  useUpdateTripTagAssignments: () => ({ isPending: false, mutateAsync: mockUpdateAssignments }),
  useTripTags: () => ({ data: [{ id: 'school', name: 'school', color_token: 'accent' }], isLoading: false, isError: false, isSuccess: true, refetch: vi.fn() }),
  useCreateTripTag: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTripDetailData: () => ({
    data: {
      trip: {
      id: 'trip-1',
      vehicle_id: 'vehicle-1',
      started_at: '2024-01-01T12:00:00Z',
      ended_at: '2024-01-01T13:00:00Z',
      distance_mi: 18.3,
      energy_used_kwh: 6.5,
      efficiency_wh_mi: 355,
      max_speed_mph: 72,
      drive_mode: 'everyday',
      soc_start: 80,
      soc_end: 68,
      duration_seconds: 3600,
      tags: [{ id: 'school', vehicle_id: 'vehicle-1', name: 'school', color_token: 'accent', created_by: 'user-1', created_at: '', updated_at: '' }],
      ...mapHarness.tripOverrides,
      },
      sample_interval_seconds: 30,
      samples: {
        elapsed_s: [30], lat: [1], lng: [2], altitude_m: [10], speed_mph: [45], power_kw: [42], regen_power_kw: [0], battery_level: [80],
        outside_temp_c: [12], cabin_temp_c: [20], driver_temp_c: [20], hvac_active: [true], tire_fl_psi: [48], tire_fr_psi: [47], tire_rl_psi: [49], tire_rr_psi: [49],
      },
    },
  }),
}));

vi.mock('../../components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../components/layout/AuthGuard', () => ({ AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@riviamigo/ui/lib/utils', async (importOriginal) => ({
  // Keep the real conversion constants; unitConversion reads them from this module.
  ...(await importOriginal<typeof import('@riviamigo/ui/lib/utils')>()),
  formatMiles: (v: number) => `${v} mi`,
  formatDuration: (v: number) => `${v} min`,
  formatMph: (v: number) => `${v.toFixed(1)} mph`,
  formatEfficiencyValue: (v: number) => `${v}`,
  getEfficiencyUnitLabel: () => 'Wh/mi',
  getUnitPreferences: () => ({ temperature_unit: 'celsius', pressure_unit: 'psi' }),
  cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
}));

import { TripDetailContent } from '../trips.$tripId';

describe('Trip detail page', () => {
  it('renders trip stat cards and synchronized sections', () => {
    render(<TripDetailContent />);

    expect(screen.getByText('Location unavailable')).toBeInTheDocument();
    expect(screen.getByText('Distance Driven')).toBeInTheDocument();
    expect(screen.getByText('Avg. Effic. (Wh/mi)')).toBeInTheDocument();
    expect(screen.getByText('Avg. Speed')).toBeInTheDocument();
    expect(screen.queryByText('Top Speed')).not.toBeInTheDocument();
    expect(screen.getByText('Max 72.0 mph')).toBeInTheDocument();
    expect(screen.getByText('Duration')).toBeInTheDocument();
    expect(screen.getByText('Drive Chart')).toBeInTheDocument();
    expect(screen.getByText('Speed Histogram')).toBeInTheDocument();
    expect(screen.getByText('Temperature')).toBeInTheDocument();
    expect(screen.getByText('Tire Pressure')).toBeInTheDocument();
    expect(screen.getByTestId('trip-map-chart')).toBeInTheDocument();
  });

  it('starts the route map at the trip start when the first fix came later', () => {
    // #158: the first stored fix was well into the drive; the trip's own start
    // (where the vehicle was parked) begins the drawn route.
    mapHarness.tripOverrides = { start_lat: 1.01, start_lng: 2 };
    mapHarness.tracks.length = 0;
    try {
      render(<TripDetailContent />);
    } finally {
      mapHarness.tripOverrides = {};
    }

    expect(mapHarness.tracks.at(-1)).toEqual([{ lat: 1.01, lng: 2 }, { lat: 1, lng: 2 }]);
  });

  it('navigates back to the trips page', () => {
    render(<TripDetailContent />);

    fireEvent.click(screen.getByRole('button', { name: 'Back to trips' }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/trips' });
  });

  it('opens the shared tag editor and saves the selected tags', async () => {
    render(<TripDetailContent />);

    expect(screen.getByText('School')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show trip tags' }));
    const tagInput = screen.getByRole('textbox', { name: 'Add tags to this trip' });
    expect(tagInput).toBeInTheDocument();
    expect(tagInput.parentElement).toHaveClass('rounded-lg', 'border', 'border-border', 'bg-bg-surface', 'px-2', 'py-1');
    expect(tagInput.parentElement).toHaveClass('focus-within:border-accent', 'focus-within:ring-1');
    expect(tagInput).toHaveClass('focus-visible:outline-none', 'focus-visible:outline-offset-0');
    expect(screen.getByLabelText('Edit trip tags')).toHaveClass('w-full');
    expect(screen.getByRole('button', { name: 'Clear trip tags' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mockUpdateAssignments).toHaveBeenCalledWith({ trip_ids: ['trip-1'], tag_ids: ['school'], mode: 'replace' }));
  });

  describe('drive conditions', () => {
    const show = (overrides: Record<string, unknown>) => {
      mapHarness.tripOverrides = overrides;
      try {
        render(<TripDetailContent />);
      } finally {
        mapHarness.tripOverrides = {};
      }
      return within(screen.getByRole('region', { name: 'Drive Conditions' }));
    };

    it('says what was not reported, and still lets a trailer be marked', () => {
      const card = show({});
      expect(card.getAllByText('Not reported')).toHaveLength(2);
      expect(card.queryByText('Use what the vehicle reported')).not.toBeInTheDocument();
      fireEvent.change(card.getByLabelText('Trailer'), { target: { value: 'yes' } });
      expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', trailer: 'yes' });
      expect(screen.queryByRole('region', { name: 'Planned vs Actual' })).not.toBeInTheDocument();
    });

    it('describes the drive and offers to undo a correction', () => {
      const card = show({
        pack_temp_avg_c: 11.6, pack_temp_min_c: 9, pack_temp_max_c: 14,
        regen_limited_cold_seconds: 720, accel_limited_cold_seconds: 0, power_limited_cold_seconds: 20,
        trailer_connected: true, trailer_source: 'manual',
        driver_id: 'd1', driver_name: 'Alex', driver_source: 'vehicle',
      });
      expect(card.getByText(/ average$/)).toBeInTheDocument();
      expect(card.getByText('Regen for 12 min, power for under 1m')).toBeInTheDocument();
      expect(card.getByText('Left out of your average efficiency. Corrected by hand')).toBeInTheDocument();
      expect(card.getByLabelText('Driver')).toHaveValue('d1');
      expect(card.getByText('Use what the vehicle reported')).toBeInTheDocument();
      fireEvent.change(card.getByLabelText('Trailer'), { target: { value: 'vehicle' } });
      expect(mockCorrect).toHaveBeenLastCalledWith({ tripId: 'trip-1', trailer: 'vehicle' });
    });

    const plan = {
      planned_at: '2024-01-01T12:00:00Z', start_soc: 80, arrival_soc: 70, energy_kwh: 12, distance_mi: 18,
      driven_mi: 18.3, used_kwh: 15, reached: true,
    };

    it('compares the plan with a trip that reached it', () => {
      show({ plan });
      const card = within(screen.getByRole('region', { name: 'Planned vs Actual' }));
      expect(card.getByRole('row', { name: /Battery on arrival/ })).toHaveTextContent('70%68%2 points lower');
      expect(card.getByRole('row', { name: /Energy/ })).toHaveTextContent('25% more');
    });

    it('shows the plan alone when the trip ended elsewhere', () => {
      show({ plan: { ...plan, reached: false } });
      const card = within(screen.getByRole('region', { name: 'Planned vs Actual' }));
      expect(card.getByRole('row', { name: /Battery on arrival/ })).toHaveTextContent('70%—');
      expect(card.getByText(/nothing to compare/)).toBeInTheDocument();
      expect(card.queryByText(/more|less|higher|lower/)).not.toBeInTheDocument();
    });

    it('does not claim the trip ended elsewhere when that is unknown', () => {
      show({ plan: { ...plan, driven_mi: null, reached: null } });
      const card = within(screen.getByRole('region', { name: 'Planned vs Actual' }));
      expect(card.getByText(/aren't enough readings to tell/)).toBeInTheDocument();
      expect(card.queryByText(/ended somewhere other/)).not.toBeInTheDocument();
    });
  });
});
