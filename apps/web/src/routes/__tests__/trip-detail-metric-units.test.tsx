import React from 'react';
import { render, screen } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';

const captured = vi.hoisted(() => ({
  charts: [] as Array<{
    yUnit?: string;
    yRightUnit?: string;
    series: Array<{ key: string; values: Array<number | null> }>;
  }>,
  bins: [] as Array<{ label: string; count: number }>,
}));

vi.mock('@riviamigo/ui/primitives', async () => {
  const m = await import('../../test/mockPrimitives');
  return m;
});

vi.mock('@riviamigo/ui/hooks', () => ({
  useDocumentTheme: () => false,
  useDocumentPalette: () => 'classic',
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useParams: () => ({ tripId: 'trip-1' }),
  };
});

vi.mock('@riviamigo/ui/charts', () => ({
  DEFAULT_CURVE_SMOOTHING: 0.2,
  DEFAULT_CHART_TIME_FILTER: '15m',
  DEFAULT_SPRITE_TIME_FILTER: '24h',
  getChartColor: () => '#fff',
  TripMapChart: () => <div data-testid="trip-map-chart" />,
  RichTimeSeriesChart: (props: (typeof captured.charts)[number]) => {
    captured.charts.push(props);
    return <div data-testid="rich-time-series-chart" />;
  },
  CHART_COLORS: {
    accent: '#fff', success: '#fff', sky: '#fff', emerald: '#fff', warning: '#fff', teal: '#fff', violet: '#fff',
  },
  SpeedHistogramChart: (props: { bins: Array<{ label: string; count: number }> }) => {
    captured.bins = props.bins;
    return <div data-testid="speed-histogram-chart" />;
  },
}));

vi.mock('@riviamigo/hooks', () => ({
  useBasemapConfig: () => ({ data: undefined, isLoading: false }),
  useVehicleDrivers: () => ({ data: [] }),
  useCorrectTripDriveData: () => ({ isPending: false, isError: false, mutate: vi.fn() }),
  useUserPreferences: () => ({ data: { map_style: 'follow-theme' } }),
  useAuth: () => ({ defaultVehicleId: null, accessToken: null }),
  useResolvedVehicleSelection: () => ({ authReady: true, effectiveVehicleId: 'vehicle-1', vehicleSelectionReady: true, vehicles: [{ id: 'vehicle-1', membership_role: 'owner' }] }),
  useUpdateTripTagAssignments: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useTripTags: () => ({ data: [], isLoading: false, isError: false, isSuccess: true, refetch: vi.fn() }),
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
        tags: [],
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

import { TripDetailContent } from '../trips.$tripId';

const imperialPreferences: UnitPreferences = {
  mode: 'imperial',
  distance_unit: 'miles',
  speed_unit: 'mph',
  temperature_unit: 'fahrenheit',
  pressure_unit: 'psi',
  altitude_unit: 'feet',
  place_radius_unit: 'feet',
  efficiency_display: 'distance_per_energy',
};

const metricPreferences: UnitPreferences = {
  mode: 'metric',
  distance_unit: 'kilometers',
  speed_unit: 'kmh',
  temperature_unit: 'celsius',
  pressure_unit: 'kpa',
  altitude_unit: 'meters',
  place_radius_unit: 'meters',
  efficiency_display: 'distance_per_energy',
};

function seriesValue(chart: (typeof captured.charts)[number] | undefined, key: string) {
  return chart?.series.find((series) => series.key === key)?.values[0];
}

beforeEach(() => {
  window.localStorage.clear();
  captured.charts = [];
  captured.bins = [];
});

afterEach(() => {
  window.localStorage.clear();
});

describe('Trip detail units', () => {
  it('shows speed, elevation and temperature in metric units when the preference is metric', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    render(<TripDetailContent />);

    const drive = captured.charts.find((chart) => chart.yRightUnit === 'km/h');
    expect(seriesValue(drive, 'speed')).toBeCloseTo(45 * 1.609344, 4);

    const elevation = captured.charts.find((chart) => chart.yUnit === 'm');
    expect(seriesValue(elevation, 'elevation')).toBeCloseTo(10, 6);

    const temperature = captured.charts.find((chart) => chart.yUnit === '°C');
    expect(seriesValue(temperature, 'outside')).toBeCloseTo(12, 6);

    // Histogram bins are 10 km/h wide in metric; labels are numbers, the unit sits in the subtitle.
    expect(captured.bins.map((bin) => bin.label)).toContain('70-80');
    expect(screen.getByText('Approximate time across speed bands (km/h)')).toBeInTheDocument();
  });

  it('keeps imperial units for the same trip under imperial preferences', () => {
    setUnitPreferences(imperialPreferences, { suppressEvent: true });
    render(<TripDetailContent />);

    const drive = captured.charts.find((chart) => chart.yRightUnit === 'mph');
    expect(seriesValue(drive, 'speed')).toBe(45);

    const elevation = captured.charts.find((chart) => chart.yUnit === 'ft');
    expect(seriesValue(elevation, 'elevation')).toBeCloseTo(32.8084, 3);

    const temperature = captured.charts.find((chart) => chart.yUnit === '°F');
    expect(seriesValue(temperature, 'outside')).toBeCloseTo(53.6, 6);

    expect(captured.bins.map((bin) => bin.label)).toContain('45-50');
  });
});
