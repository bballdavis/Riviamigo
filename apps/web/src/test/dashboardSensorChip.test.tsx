import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getUnitPreferences, setUnitPreferences } from '@riviamigo/ui/lib/utils';
import { SensorChipValue, splitValueUnit, valueWidthEm } from '../../../../packages/dashboards/src/widgets/sensor/SensorChipCard';

const metricMocks = vi.hoisted(() => ({
  value: {
    metric: 'total_miles',
    value: 12345 as number | null,
    unit: 'mi' as string | null,
    label: 'Total Distance',
    ts: '2026-05-07T00:00:00Z' as string | null,
  },
  series: [
    { ts: '2026-05-01T00:00:00Z', value: 10 },
    { ts: '2026-05-02T00:00:00Z', value: 18 },
    { ts: '2026-05-03T00:00:00Z', value: 14 },
  ] as Array<{ ts: string; value: number | null }>,
  metricSeriesCalls: [] as Array<{
    vehicleId: string | null;
    metric: string | null;
    from: string | null;
    to: string | null;
  }>,
  metricBatchCalls: [] as Array<{ vehicleId: string | null; metric: string | null; from: string | null; to: string | null }>,
  batteryHealth: null as null | {
    usable_now_kwh: number | null;
    usable_new_kwh: number | null;
    battery_health_pct: number | null;
    estimated_degradation_pct: number | null;
    charging_cycles: number | null;
    charge_count: number;
    total_energy_added_kwh: number | null;
    total_energy_used_kwh: number | null;
    charging_efficiency_pct: number | null;
  },
  chargingSummary: null as null | {
    session_count: number;
    total_energy_kwh: number | null;
    total_cost_usd: number | null;
    home_kwh: number | null;
    away_kwh: number | null;
    unknown_location_kwh: number | null;
    ac_kwh: number | null;
    dc_kwh: number | null;
    charging_cycles: number | null;
    charging_efficiency_pct: number | null;
    max_charge_rate_kw: number | null;
    max_charge_limit_pct: number | null;
    total_delivered_kwh?: number | null;
    delivered_session_count?: number;
    total_into_battery_kwh?: number | null;
    estimated_into_battery_kwh?: number | null;
    into_battery_session_count?: number;
  },
  efficiencySummary: {
    avg: 200,
    p10: 180,
    p90: 220,
    total_miles: 120,
    efficiency_miles: 120,
    coverage_percent: 100,
  } as null | {
    avg: number;
    p10: number;
    p90: number;
    total_miles: number;
    efficiency_miles: number;
    coverage_percent: number;
    overall?: { wh_per_mi: number; energy_used_kwh: number; miles: number } | null;
  },
  vehicleStatus: null as null | Record<string, unknown>,
}));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useMetricValue: () => ({
      data: metricMocks.value,
    }),
    useMetricSeries: (
      vehicleId: string | null,
      metric: string | null,
      from: string | null,
      to: string | null
    ) => {
      metricMocks.metricSeriesCalls.push({ vehicleId, metric, from, to });
      return { data: metricMocks.series };
    },
    useMetricBatch: (vehicleId: string | null, metrics: Array<{ metric?: string }> | undefined, from: string | null, to: string | null) => {
      metricMocks.metricBatchCalls.push({ vehicleId, metric: metrics?.[0]?.metric ?? null, from, to });
      return {
        data: {
          values: [metricMocks.value],
          series: [{ metric: metricMocks.value.metric, points: metricMocks.series }],
          bucket: 'day',
          max_points: 96,
        },
        isFetching: false,
      };
    },
    useEfficiencySummary: () => ({ data: metricMocks.efficiencySummary, isLoading: false }),
    useBatteryHealth: () => ({ data: metricMocks.batteryHealth, isLoading: false }),
    useChargingSummary: () => ({ data: metricMocks.chargingSummary, isLoading: false }),
    useChargingSummaryDetails: () => ({ data: undefined, isError: false }),
    useCurrentVehicleStatus: () => ({ data: metricMocks.vehicleStatus, isLoading: false }),
    useMetricCatalog: () => ({ data: [] }),
    useChargingChartSeries: () => ({
      data: { daily: [], daily_sessions: [{ cost_usd: 12.6, energy_added_kwh: 30 }] },
      isPlaceholderData: false,
    }),
  };
});

import { DashboardRenderer } from '@riviamigo/dashboards';
import { MiniSparkline, resolveCanvasColor } from '@riviamigo/ui/charts';
import { applyThemePreferences } from '@riviamigo/ui/lib/theme';
import type { DashboardConfig } from '@riviamigo/dashboards';
import { getSensorDefinition, resolveSensorColorToken } from '../../../../packages/dashboards/src/widgets/sensor/sensorDefinitions';

const defaultCtx = {
  vehicleId: 'vehicle-1',
  timeframe: {
    kind: 'custom' as const,
    from: new Date('2026-05-01T00:00:00Z'),
    to: new Date('2026-05-07T00:00:00Z'),
  },
  from: '2026-05-01',
  to: '2026-05-07',
};

function config(
  showSprite: boolean,
  accentBorder = false,
  options: Record<string, unknown> = {},
  definitionId = 'total_miles',
  title = 'Total Distance'
): DashboardConfig {
  return {
    schemaVersion: 2,
    id: '00000000-0000-0000-0000-000000000099',
    slug: 'sensor-test',
    name: 'Sensor Test',
    isDefault: false,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets: [
      {
        id: 'd9000009-0000-0000-0000-000000000001',
        componentType: 'sensor',
        definitionId,
        title,
        options: {
          metric: definitionId,
          icon: 'route',
          chartType: 'line',
          showSprite,
          accentBorder,
          showSubtitle: false,
          ...options,
        },
        layout: { x: 0, y: 0, w: 3, h: 2 },
      },
    ],
  };
}

describe('dashboard sensor chips', () => {
  beforeEach(() => {
    applyThemePreferences({ mode: 'dark', palette: 'classic' });
    metricMocks.value = {
      metric: 'total_miles',
      value: 12345,
      unit: 'mi',
      label: 'Total Distance',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.series = [
      { ts: '2026-05-01T00:00:00Z', value: 10 },
      { ts: '2026-05-02T00:00:00Z', value: 18 },
      { ts: '2026-05-03T00:00:00Z', value: 14 },
    ];
    metricMocks.batteryHealth = null;
    metricMocks.chargingSummary = null;
    metricMocks.efficiencySummary = {
      avg: 200,
      p10: 180,
      p90: 220,
      total_miles: 120,
      efficiency_miles: 120,
      coverage_percent: 100,
    };
    metricMocks.vehicleStatus = null;
    metricMocks.metricSeriesCalls = [];
    metricMocks.metricBatchCalls = [];
  });

  it('renders the sprite as a bottom background layer when enabled', () => {
    render(<DashboardRenderer config={config(true)} ctx={defaultCtx} />);

    const layer = screen.getByTestId('sensor-sprite-layer');
    expect(layer).toHaveClass('absolute');
    expect(layer).toHaveStyle({ bottom: '0px', left: '0px', right: '0px' });
    expect(layer.querySelector('canvas')).not.toBeNull();
    expect(layer.querySelector('[data-sparkline-renderer="canvas"]')).not.toBeNull();
    expect(layer.querySelector('[data-sparkline-filter="24h"]')).not.toBeNull();
    expect(screen.queryByText('miles per day')).not.toBeInTheDocument();
  });

  it('allows line sprite filtering to be disabled', () => {
    render(
      <DashboardRenderer config={config(true, false, { timeFilter: 'raw' })} ctx={defaultCtx} />
    );

    const layer = screen.getByTestId('sensor-sprite-layer');
    expect(layer.querySelector('[data-sparkline-filter="raw"]')).not.toBeNull();
    expect(layer.querySelector('canvas')).not.toBeNull();
  });

  it('bins bar sprites into 24-hour windows by default', () => {
    render(
      <DashboardRenderer config={config(true, false, { chartType: 'bar' })} ctx={defaultCtx} />
    );

    expect(screen.getByTestId('sensor-sprite-layer').querySelector('[data-sparkline-filter="24h"]')).not.toBeNull();
  });

  it('keeps raw bars available when individual events matter', () => {
    render(
      <DashboardRenderer config={config(true, false, { chartType: 'bar', timeFilter: 'raw' })} ctx={defaultCtx} />
    );

    expect(screen.getByTestId('sensor-sprite-layer').querySelector('[data-sparkline-filter="raw"]')).not.toBeNull();
  });

  it('records the selected timestamp filter on the sprite renderer', () => {
    const { unmount } = render(
      <MiniSparkline
        data={metricMocks.series}
        type="line"
        timeFilter="15m"
        height={36}
      />
    );

    const lowFilter = document.querySelector('[data-sparkline-state="series"]');
    expect(lowFilter).toHaveAttribute('data-sparkline-filter', '15m');

    unmount();

    render(
      <MiniSparkline
        data={metricMocks.series}
        type="line"
        timeFilter="7d"
        height={36}
      />
    );

    const highFilter = document.querySelector('[data-sparkline-state="series"]');
    expect(highFilter).toHaveAttribute('data-sparkline-filter', '7d');
    expect(highFilter?.querySelector('canvas')).not.toBeNull();
  });

  it('keeps a raw timestamp filter available for sparse data', () => {
    render(
      <MiniSparkline
        data={[
          { ts: '2026-05-01T00:00:00Z', value: 10 },
          { ts: '2026-05-02T00:00:00Z', value: 18 },
        ]}
        type="line"
        timeFilter="raw"
        height={36}
      />
    );

    const sparkline = document.querySelector('[data-sparkline-state="series"]');
    expect(sparkline).toHaveAttribute('data-sparkline-filter', 'raw');
    expect(sparkline?.querySelector('canvas')).not.toBeNull();
  });

  it('compresses bar sprites into summed time bins when a display filter is selected', () => {
    render(
      <MiniSparkline
        data={[
          { ts: '2026-05-01T00:05:00Z', value: 1 },
          { ts: '2026-05-01T00:50:00Z', value: 1 },
          { ts: '2026-05-01T01:10:00Z', value: 1 },
        ]}
        type="bar"
        timeFilter="1h"
        height={36}
      />
    );

    const sparkline = document.querySelector('[data-sparkline-state="series"]');
    expect(sparkline).toHaveAttribute('data-sparkline-filter', '1h');
    expect(sparkline).toHaveAttribute('data-sparkline-aggregation', 'sum');
    expect(sparkline).toHaveAttribute('data-sparkline-point-count', '2');
  });

  // Last 7 days reaches from the same day last week to the end of today: eight days.
  const lastWeek = { ...defaultCtx, from: '2026-05-01T00:00:00.000Z', to: '2026-05-08T23:59:59.999Z' };

  it.each([
    ['a built-in card covers the selected range', 'total_miles', { windowDays: 30 }, '8'],
    ['a card with its own number of days keeps it', 'total_miles', { windowDays: 14 }, '14'],
    ['a reading such as the odometer keeps its days', 'odometer_miles', { windowDays: 30 }, '30'],
  ])('daily graph: %s', (_name, definitionId, extra, bars) => {
    metricMocks.value = { ...metricMocks.value, metric: definitionId };
    metricMocks.series = [
      { ts: '2026-05-07T12:00:00Z', value: 40 },
      { ts: '2026-05-08T12:00:00Z', value: 55 },
    ];
    render(
      <DashboardRenderer
        config={config(true, false, { chartType: 'daily_delta', metric: definitionId, ...extra }, definitionId, 'Card')}
        ctx={lastWeek}
      />
    );

    expect(screen.getByTestId('sensor-sprite-layer').querySelector('[data-sparkline-point-count]'))
      .toHaveAttribute('data-sparkline-point-count', bars);
  });

  it('applies the configured curve color', () => {
    render(
      <DashboardRenderer config={config(true, false, { curveColor: 'sky' })} ctx={defaultCtx} />
    );

    expect(screen.getByTestId('sensor-sprite-layer').querySelector('canvas')).not.toBeNull();
  });

  it('uses an explicit curve color for the sensor accent as well as its sprite', () => {
    applyThemePreferences({ mode: 'light', palette: 'rad' });

    render(
      <DashboardRenderer
        config={config(true, true, { curveColor: 'series-07', valueColor: 'data' })}
        ctx={defaultCtx}
      />
    );

    const chip = screen.getByTestId('sensor-chip');
    expect(chip).toHaveAttribute('style', expect.stringContaining('border-color: var(--rm-series-07)'));
    expect(chip.outerHTML).toContain('color: var(--rm-series-07)');
    expect(chip.querySelector('.font-mono')).toHaveAttribute('style', expect.stringContaining('var(--rm-series-07-text)'));
  });

  it('resolves theme tokens for Canvas without replacing an explicit editor color', () => {
    const canvas = document.createElement('canvas');
    canvas.style.setProperty('--rm-accent', 'rgb(27, 125, 232)');

    expect(resolveCanvasColor(canvas, 'var(--rm-accent)')).toBe('rgb(27, 125, 232)');
    expect(resolveCanvasColor(canvas, '#38bdf8')).toBe('#38bdf8');
  });

  it('hides the sprite when disabled and applies the orange border option independently', () => {
    render(<DashboardRenderer config={config(false, true)} ctx={defaultCtx} />);

    expect(screen.queryByTestId('sensor-sprite-layer')).not.toBeInTheDocument();
    expect(screen.getByTestId('sensor-chip')).toHaveAttribute('style', expect.stringContaining('border-color: var(--rm-chart-accent)'));
  });

  it('keeps automatic metric colors monochrome in Classic and maps categories in RAD', () => {
    const mappings = [
      ['energy_charged', 'series-01'],
      ['total_trips', 'series-02'],
      ['total_miles', 'series-03'],
      ['trip_miles', 'series-03'],
      ['avg_efficiency', 'series-04'],
      ['avg_gross_efficiency', 'series-05'],
      ['avg_outside_temp_c', 'series-06'],
      ['avg_trip_speed_mph', 'series-07'],
    ] as const;

    for (const [metric, token] of mappings) {
      expect(resolveSensorColorToken(metric, null, 'classic')).toBe('accent');
      expect(resolveSensorColorToken(metric, null, 'rad')).toBe(token);
    }
  });

  it('maps Charging and Battery source chips to stable RAD data categories', () => {
    const mappings = [
      ['charging_sessions_summary', 'series-02'],
      ['charging_total_energy', 'series-01'],
      ['charging_cycles_summary', 'series-13'],
      ['charging_total_cost', 'series-08'],
      ['charging_home_share', 'series-07'],
      ['charging_dc_share', 'series-09'],
      ['charging_efficiency_summary', 'series-04'],
      ['charging_max_limit', 'series-10'],
      ['charging_max_rate', 'series-11'],
      ['charging_avg_session', 'series-01'],
      ['battery_health_pct', 'series-05'],
      ['estimated_degradation_pct', 'series-06'],
      ['usable_capacity', 'series-12'],
      ['max_range', 'series-03'],
      ['charge_count', 'series-02'],
      ['charging_cycles_health', 'series-13'],
      ['battery_energy_added', 'series-01'],
      ['battery_charge_efficiency', 'series-04'],
    ] as const;

    for (const [definitionId, token] of mappings) {
      const definition = getSensorDefinition(definitionId);
      expect(definition, definitionId).toBeDefined();
      expect(resolveSensorColorToken(null, definition, 'classic')).toBe('accent');
      expect(resolveSensorColorToken(null, definition, 'rad')).toBe(token);
    }
  });

  it('renders the mapped RAD color through the shared chip renderer', () => {
    applyThemePreferences({ mode: 'light', palette: 'rad' });

    for (const [metric, token] of [
      ['energy_charged', 'series-01'],
      ['total_trips', 'series-02'],
      ['total_miles', 'series-03'],
      ['avg_efficiency', 'series-04'],
    ] as const) {
      const view = render(
        <DashboardRenderer config={config(false, false, {}, metric, metric)} ctx={defaultCtx} />
      );

      expect(view.container.querySelector('[data-testid="sensor-chip"]')?.outerHTML).toContain(`color: var(--rm-${token}-text)`);
      view.unmount();
    }
  });

  it('keeps light RAD Total Trips bright for graphics and readable for the value', () => {
    applyThemePreferences({ mode: 'light', palette: 'rad' });

    render(
      <DashboardRenderer
        config={config(true, true, { valueColor: 'data' }, 'total_trips', 'Total Trips')}
        ctx={defaultCtx}
      />
    );

    const chip = screen.getByTestId('sensor-chip');
    expect(chip).toHaveAttribute('style', expect.stringContaining('border-color: var(--rm-series-02)'));
    expect(chip.outerHTML).toContain('color: var(--rm-series-02)');
    expect(chip.querySelector('.font-mono')).toHaveAttribute('style', expect.stringContaining('var(--rm-series-02-text)'));
  });

  it('renders automatic source-chip colors and readable light values for RAD', () => {
    applyThemePreferences({ mode: 'light', palette: 'rad' });
    metricMocks.batteryHealth = {
      usable_now_kwh: 111.6,
      usable_new_kwh: 109.0,
      battery_health_pct: 102.4,
      estimated_degradation_pct: 0,
      charging_cycles: 18,
      charge_count: 22,
      total_energy_added_kwh: 1800,
      total_energy_used_kwh: 1900,
      charging_efficiency_pct: 94.4,
    };
    metricMocks.chargingSummary = {
      session_count: 6,
      total_energy_kwh: 240,
      total_cost_usd: 48,
      home_kwh: 180,
      away_kwh: 60,
      unknown_location_kwh: 20,
      ac_kwh: 120,
      dc_kwh: 120,
      charging_cycles: 4,
      charging_efficiency_pct: 92.5,
      max_charge_rate_kw: 164.2,
      max_charge_limit_pct: 85,
    };

    for (const [definitionId, title, token] of [
      ['charging_total_energy', 'Total Energy', 'series-01'],
      ['battery_health_pct', 'Battery Health', 'series-05'],
    ] as const) {
      const view = render(<DashboardRenderer config={config(false, true, {}, definitionId, title)} ctx={defaultCtx} />);
      const chip = screen.getByTestId('sensor-chip');
      expect(chip.outerHTML).toContain(`var(--rm-${token})`);
      expect(chip.querySelector('.font-mono')).toHaveAttribute('style', expect.stringContaining(`var(--rm-${token}-text)`));
      view.unmount();
    }
  });

  it('adds the average price to Total Cost, and not to a card pointed at another figure', () => {
    metricMocks.chargingSummary = {
      session_count: 6,
      total_energy_kwh: 240,
      total_cost_usd: 48,
      home_kwh: 180,
      away_kwh: 60,
      unknown_location_kwh: 20,
      ac_kwh: 120,
      dc_kwh: 120,
      charging_cycles: 4,
      charging_efficiency_pct: 92.5,
      max_charge_rate_kw: 164.2,
      max_charge_limit_pct: 85,
    };
    const totalCost = (options: Record<string, unknown>) => render(
      <DashboardRenderer config={config(false, false, { metric: '', ...options }, 'charging_total_cost', 'Total Cost')} ctx={defaultCtx} />
    );

    const view = totalCost({});
    expect(screen.getByText('$0.42/kWh avg')).toBeInTheDocument();
    view.unmount();

    const other = totalCost({ valuePath: 'total_energy_kwh' });
    expect(screen.queryByText('$0.42/kWh avg')).not.toBeInTheDocument();
    other.unmount();

    totalCost({ valueFormula: '[total_cost_usd] / [session_count]' });
    expect(screen.queryByText('$0.42/kWh avg')).not.toBeInTheDocument();
  });

  it('shows an empty sprite state for sparse bounded range data instead of falling back to latest', () => {
    metricMocks.series = [];

    render(<DashboardRenderer config={config(true)} ctx={defaultCtx} />);

    const layer = screen.getByTestId('sensor-sprite-layer');
    expect(layer.querySelector('[data-sparkline-state="empty"]')).not.toBeNull();
    expect(layer.querySelectorAll('path, rect').length).toBeGreaterThan(0);
  });

  it('keeps a visible sprite for sparse lifetime data', () => {
    metricMocks.series = [];

    render(
      <DashboardRenderer
        config={config(true)}
        ctx={{
          vehicleId: 'vehicle-1',
          timeframe: { kind: 'lifetime' },
          from: null,
          to: null,
        }}
      />
    );

    const layer = screen.getByTestId('sensor-sprite-layer');
    expect(layer.querySelector('[data-sparkline-state="single"]')).not.toBeNull();
    expect(layer.querySelector('canvas')).not.toBeNull();
  });

  it('without a graph, shows a value from the range and says why one from outside it is left out', () => {
    metricMocks.series = [];
    const off = config(true, false, { chartType: 'none', timeframeScope: 'range' });
    const { unmount } = render(<DashboardRenderer config={off} ctx={defaultCtx} />);
    expect(screen.getByTestId('sensor-chip')).toHaveTextContent('12,345');
    unmount();
    metricMocks.value = { ...metricMocks.value, ts: '2026-04-01T00:00:00Z' };
    render(<DashboardRenderer config={off} ctx={defaultCtx} />);
    expect(screen.getByTestId('sensor-chip')).not.toHaveTextContent('12,345');
    fireEvent.click(screen.getByRole('button', { name: 'About Total Distance' }), { detail: 0 });
    expect(screen.getByRole('tooltip')).toHaveTextContent('The latest reading is from outside the selected date range.');
  });

  it('shows an empty sprite state when both series and value are missing', () => {
    metricMocks.value = { ...metricMocks.value, value: null };
    metricMocks.series = [];

    render(<DashboardRenderer config={config(true)} ctx={defaultCtx} />);

    const layer = screen.getByTestId('sensor-sprite-layer');
    expect(layer.querySelector('[data-sparkline-state="empty"]')).not.toBeNull();
    expect(layer.querySelectorAll('path, rect').length).toBeGreaterThan(0);
  });

  it('shows the weighted avg efficiency value instead of the latest series point', () => {
    metricMocks.value = {
      metric: 'avg_efficiency',
      value: 200,
      unit: 'Wh/mi',
      label: 'Avg Efficiency',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.series = [
      { ts: '2026-05-01T00:00:00Z', value: 1000 },
      { ts: '2026-05-02T00:00:00Z', value: 330 },
      { ts: '2026-05-03T00:00:00Z', value: 999 },
    ];

    render(
      <DashboardRenderer
        config={config(true, false, {}, 'avg_efficiency', 'Avg Efficiency')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('5.0 mi/kWh')).toBeInTheDocument();
    expect(screen.queryByText('1.0 mi/kWh')).not.toBeInTheDocument();
  });

  it('uses the server-calculated range value instead of the latest gross-efficiency bucket', () => {
    metricMocks.value = {
      metric: 'avg_gross_efficiency',
      value: 333,
      unit: 'Wh/mi',
      label: 'Efficiency Without Regen',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.series = [
      { ts: '2026-05-01T00:00:00Z', value: 8 },
      { ts: '2026-05-02T00:00:00Z', value: null },
      { ts: '2026-05-03T00:00:00Z', value: 13 },
      { ts: '2026-05-04T00:00:00Z', value: null },
      { ts: '2026-05-05T00:00:00Z', value: 31 },
    ];

    render(
      <DashboardRenderer
        config={config(true, false, {}, 'avg_gross_efficiency', 'Efficiency Without Regen')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('3.0 mi/kWh')).toBeInTheDocument();
    expect(screen.queryByText('32.3 mi/kWh')).not.toBeInTheDocument();
  });

  it.each([['mph', '38 mph'], ['kmh', '61 km/h']] as const)('shows average trip speed in %s', (speed_unit, shown) => {
    const units = getUnitPreferences();
    onTestFinished(() => { setUnitPreferences(units); });
    setUnitPreferences({ ...units, speed_unit });
    metricMocks.value = { metric: 'avg_trip_speed_mph', value: 38, unit: 'mph', label: 'Avg Trip Speed', ts: '2026-05-07T00:00:00Z' };
    metricMocks.series = [{ ts: '2026-05-01T00:00:00Z', value: 20 }, { ts: '2026-05-02T00:00:00Z', value: 55 }];

    render(<DashboardRenderer config={config(true, false, {}, 'avg_trip_speed_mph', 'Avg Speed')} ctx={defaultCtx} />);

    expect(screen.getByText(shown)).toBeInTheDocument();
  });

  it.each([['avg_trip_speed_mph', 'mph'], ['avg_gross_efficiency', 'Wh/mi']])('shows a dash for %s without a value', (metric, unit) => {
    metricMocks.value = { metric, value: null, unit, label: metric, ts: '2026-05-07T00:00:00Z' };
    metricMocks.series = [];

    render(<DashboardRenderer config={config(true, false, {}, metric, 'Card')} ctx={defaultCtx} />);

    expect(screen.getByText('-')).toBeInTheDocument();
  });

  it('uses the server-calculated range value instead of the latest temperature bucket', () => {
    metricMocks.value = {
      metric: 'avg_outside_temp_c',
      value: 20,
      unit: 'C',
      label: 'Avg Outside Temp',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.series = [
      { ts: '2026-05-01T00:00:00Z', value: 55 },
      { ts: '2026-05-02T00:00:00Z', value: 48 },
      { ts: '2026-05-03T00:00:00Z', value: null },
      { ts: '2026-05-04T00:00:00Z', value: 62 },
      { ts: '2026-05-05T00:00:00Z', value: null },
    ];

    render(
      <DashboardRenderer
        config={config(true, false, {}, 'avg_outside_temp_c', 'Avg Outside Temp')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('68 F')).toBeInTheDocument();
    expect(screen.queryByText('62')).not.toBeInTheDocument();
  });

  it('renders consumption coverage with covered and total miles plus an accessible explanation', () => {
    metricMocks.efficiencySummary = {
      avg: 400,
      p10: 300,
      p90: 500,
      total_miles: 1211.2,
      efficiency_miles: 1199.5,
      coverage_percent: 99,
    };

    render(
      <DashboardRenderer
        config={config(false, false, {}, 'efficiency_coverage', 'Consumption Data Coverage')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('99%')).toBeInTheDocument();
    expect(screen.getByText('1,200 mi / 1,211 mi')).toBeInTheDocument();

    act(() => screen.getByRole('button', { name: 'About Consumption Data Coverage' }).focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Share of miles in this range');
  });

  it('shows overall efficiency with the energy used, and why it is missing otherwise', () => {
    const summary = { avg: 400, p10: 300, p90: 500, total_miles: 100, efficiency_miles: 100, coverage_percent: 100 };
    const renderOverall = (ctx: React.ComponentProps<typeof DashboardRenderer>['ctx'] = defaultCtx) =>
      render(<DashboardRenderer config={config(false, false, {}, 'overall_efficiency', 'Overall')} ctx={ctx} />);
    const help = () => {
      act(() => screen.getByRole('button', { name: 'About Overall' }).focus());
      return screen.getByRole('tooltip');
    };

    metricMocks.efficiencySummary = { ...summary, overall: { wh_per_mi: 500, energy_used_kwh: 50, miles: 100 } };
    let view = renderOverall();
    expect(screen.getByText('2.0 mi/kWh')).toBeInTheDocument();
    expect(help()).toHaveTextContent('50.0 kWh used over 100 mi');
    view.unmount();

    metricMocks.efficiencySummary = { ...summary, overall: null };
    view = renderOverall();
    expect(screen.getByText('-')).toBeInTheDocument();
    expect(help()).toHaveTextContent('This range is too short');
    view.unmount();

    renderOverall({ ...defaultCtx, tripTagFilter: { tagIds: ['tag-1'], tagMatch: 'all', untagged: false } });
    expect(help()).toHaveTextContent('no figure while a tag filter is on');
  });

  it('explains the distance-weighted average and its data coverage', () => {
    metricMocks.value = {
      metric: 'avg_efficiency',
      value: 400,
      unit: 'Wh/mi',
      label: 'Avg Efficiency',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.efficiencySummary = {
      avg: 400,
      p10: 300,
      p90: 500,
      total_miles: 1211.2,
      efficiency_miles: 1199.5,
      coverage_percent: 99,
    };

    render(<DashboardRenderer config={config(false, false, {}, 'avg_efficiency', 'Avg Efficiency')} ctx={defaultCtx} />);

    act(() => screen.getByRole('button', { name: 'About Avg Efficiency' }).focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Miles driven ÷ estimated battery energy used, across all trips in this range.');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Based on 1,200 mi of 1,211 mi driven');
  });

  it('passes bounded timeframe bounds into metric series for latest-mode sensor chips', () => {
    metricMocks.value = {
      metric: 'avg_outside_temp_c',
      value: 999,
      unit: null,
      label: 'Avg Outside Temp',
      ts: '2026-05-07T00:00:00Z',
    };
    metricMocks.series = [
      { ts: '2026-05-01T00:00:00Z', value: null },
      { ts: '2026-05-02T00:00:00Z', value: 57 },
      { ts: '2026-05-03T00:00:00Z', value: 63 },
    ];

    render(
      <DashboardRenderer
        config={config(true, false, {}, 'avg_outside_temp_c', 'Avg Outside Temp')}
        ctx={{
          ...defaultCtx,
          from: '2026-04-22',
          to: '2026-04-23',
          timeframe: {
            kind: 'custom',
            from: new Date('2026-04-22T00:00:00Z'),
            to: new Date('2026-04-23T00:00:00Z'),
          },
        }}
      />
    );

    const call = metricMocks.metricBatchCalls.at(-1);
    expect(call).toEqual({
      vehicleId: 'vehicle-1',
      metric: 'avg_outside_temp_c',
      from: '2026-04-22',
      to: '2026-04-23',
    });
  });

  it('renders composite sensor language without changing the compact chip visual', () => {
    metricMocks.batteryHealth = {
      usable_now_kwh: 111.6,
      usable_new_kwh: 109.0,
      battery_health_pct: 102.4,
      estimated_degradation_pct: 0,
      charging_cycles: 18,
      charge_count: 22,
      total_energy_added_kwh: 1800,
      total_energy_used_kwh: 1900,
      charging_efficiency_pct: 94.4,
    };

    render(
      <DashboardRenderer
        config={{
          ...config(false),
          widgets: [
            {
              id: 'd9000009-0000-0000-0000-000000000002',
              componentType: 'sensor',
              definitionId: 'usable_capacity',
              title: 'Usable Capacity',
              options: {},
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
          ],
        }}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('Usable Capacity')).toBeInTheDocument();
    expect(screen.getByText('(now/new)')).toBeInTheDocument();
    // The whole value is read as one phrase; the visible copy sets the unit
    // smaller and muted beside the number.
    const value = screen.getByText('111.6 kWh');
    expect(value).toHaveClass('sr-only');
    expect(value.parentElement).toHaveClass('text-fg', 'whitespace-nowrap');
    const amount = screen.getByTestId('sensor-chip-amount');
    expect(amount).toHaveAttribute('aria-hidden', 'true');
    expect(amount.firstChild?.textContent).toBe('111.6');
    expect(screen.getByText('kWh')).toHaveClass('text-fg-tertiary');
    expect(screen.getByText('/109.0 kWh')).toHaveClass('text-fg-tertiary');
  });

  it('renders battery charge cycles inline with the charge count', () => {
    metricMocks.batteryHealth = {
      usable_now_kwh: 111.6,
      usable_new_kwh: 109.0,
      battery_health_pct: 102.4,
      estimated_degradation_pct: 0,
      charging_cycles: 16,
      charge_count: 45,
      total_energy_added_kwh: 1800,
      total_energy_used_kwh: 1900,
      charging_efficiency_pct: 94.4,
    };

    render(
      <DashboardRenderer
        config={{
          ...config(false),
          widgets: [
            {
              id: 'd9000009-0000-0000-0000-000000000018',
              componentType: 'sensor',
              definitionId: 'charge_count',
              title: 'Charges',
              options: {},
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
          ],
        }}
        ctx={defaultCtx}
      />
    );

    const value = screen.getByText('45');
    const cycles = screen.getByText('(16 cycles)');
    expect(cycles.parentElement).toBe(value.parentElement);
    expect(screen.queryByText('16 cycles')).not.toBeInTheDocument();
  });

  it('shows lifetime badges only on lifetime battery cards', () => {
    metricMocks.batteryHealth = {
      usable_now_kwh: 111.6,
      usable_new_kwh: 109.0,
      battery_health_pct: 102.4,
      estimated_degradation_pct: 0,
      charging_cycles: 18,
      charge_count: 22,
      total_energy_added_kwh: 1800,
      total_energy_used_kwh: 1900,
      charging_efficiency_pct: 94.4,
    };

    render(
      <DashboardRenderer
        config={{
          ...config(false),
          widgets: [
            {
              id: 'd9000009-0000-0000-0000-000000000010',
              componentType: 'sensor',
              definitionId: 'battery_health_pct',
              title: 'Battery Health',
              options: {},
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000011',
              componentType: 'sensor',
              definitionId: 'estimated_degradation_pct',
              title: 'Estimated Degradation',
              options: {},
              layout: { x: 3, y: 0, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000012',
              componentType: 'sensor',
              definitionId: 'usable_capacity',
              title: 'Usable Capacity',
              options: {},
              layout: { x: 6, y: 0, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000013',
              componentType: 'sensor',
              definitionId: 'max_range',
              title: 'Max Range',
              options: {},
              layout: { x: 9, y: 0, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000014',
              componentType: 'sensor',
              definitionId: 'charge_count',
              title: 'Charges',
              options: {},
              layout: { x: 0, y: 2, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000015',
              componentType: 'sensor',
              definitionId: 'charging_cycles_health',
              title: 'Charging Cycles',
              options: {},
              layout: { x: 3, y: 2, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000016',
              componentType: 'sensor',
              definitionId: 'battery_energy_added',
              title: 'Energy Added',
              options: {},
              layout: { x: 6, y: 2, w: 3, h: 2 },
            },
            {
              id: 'd9000009-0000-0000-0000-000000000017',
              componentType: 'sensor',
              definitionId: 'battery_charge_efficiency',
              title: 'Charge Efficiency',
              options: {},
              layout: { x: 9, y: 2, w: 3, h: 2 },
            },
          ],
        }}
        ctx={defaultCtx}
      />
    );

    expect(screen.queryByText('Current')).not.toBeInTheDocument();
    expect(screen.getAllByText('Lifetime')).toHaveLength(4);
  });

  it('hides the Lifetime badge in a narrow chip only where a long title also has an "i"', () => {
    metricMocks.batteryHealth = {
      usable_now_kwh: null, usable_new_kwh: null, battery_health_pct: null, estimated_degradation_pct: null,
      charging_cycles: 77, charge_count: 228, total_energy_added_kwh: null, total_energy_used_kwh: null, charging_efficiency_pct: 96,
    };
    const chip = (definitionId: string, title: string, options = {}) => ({
      ...config(false), widgets: [{
        id: 'd9000009-0000-0000-0000-000000000021', componentType: 'sensor' as const, definitionId, title, options,
        layout: { x: 0, y: 0, w: 3, h: 2 },
      }],
    });
    const badgeClass = () => screen.getByText('Lifetime').parentElement?.className;

    const view = render(<DashboardRenderer config={chip('charging_cycles_health', 'Charging Cycles')} ctx={defaultCtx} />);
    // Still in the page for screen readers, and said in the popup.
    expect(badgeClass()).toContain('@max-[15rem]/chip:sr-only');
    fireEvent.click(screen.getByRole('button', { name: 'About Charging Cycles' }));
    expect(screen.getByText('Lifetime figure. The dates you pick do not change it.')).toBeInTheDocument();

    // A short title fits beside both, and a chip without an "i" already had room.
    view.rerender(<DashboardRenderer config={chip('charging_cycles_health', 'Cycles')} ctx={defaultCtx} />);
    expect(badgeClass()).not.toContain('sr-only');
    view.rerender(<DashboardRenderer config={chip('battery_charge_efficiency', 'Charge Efficiency')} ctx={defaultCtx} />);
    expect(badgeClass()).not.toContain('sr-only');
  });

  it('folds unknown charging energy into away for the home share chip', () => {
    metricMocks.chargingSummary = {
      session_count: 6,
      total_energy_kwh: 240,
      total_cost_usd: 48,
      home_kwh: 180,
      away_kwh: 60,
      unknown_location_kwh: 20,
      ac_kwh: 120,
      dc_kwh: 120,
      charging_cycles: 4,
      charging_efficiency_pct: 92.5,
      max_charge_rate_kw: 164.2,
      max_charge_limit_pct: 85,
    };

    render(
      <DashboardRenderer
        config={{
          ...config(false),
          widgets: [
            {
              id: 'd9000009-0000-0000-0000-000000000003',
              componentType: 'sensor',
              definitionId: 'charging_home_share',
              title: 'Home Charging',
              options: {},
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
          ],
        }}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('69%')).toBeInTheDocument();
    expect(screen.getByText('Home 180.0 kWh / Away 80.0 kWh')).toBeInTheDocument();
  });

  it('shows Total Energy as Rivian-delivered with the battery share beneath, marking an estimated part', () => {
    const summaryWidgets = [
      ['d9000009-0000-0000-0000-000000000022', 'charging_total_energy', 'Total Energy', 0],
      ['d9000009-0000-0000-0000-000000000023', 'charging_sessions_summary', 'Sessions', 3],
      ['d9000009-0000-0000-0000-000000000024', 'charging_efficiency_summary', 'Charge Efficiency', 6],
      ['d9000009-0000-0000-0000-000000000025', 'charging_cycles_summary', 'Charges', 9],
    ] as const;
    const summaryConfig = {
      ...config(false),
      widgets: summaryWidgets.map(([id, definitionId, title, x]) => ({
        id, componentType: 'sensor' as const, definitionId, title, options: {}, layout: { x, y: 0, w: 3, h: 2 },
      })),
    };
    metricMocks.chargingSummary = {
      session_count: 5,
      total_energy_kwh: 120,
      total_cost_usd: 20,
      home_kwh: 120,
      away_kwh: 0,
      unknown_location_kwh: 0,
      ac_kwh: 120,
      dc_kwh: 0,
      charging_cycles: 1,
      charging_efficiency_pct: 90,
      max_charge_rate_kw: 11,
      max_charge_limit_pct: 80,
      total_delivered_kwh: 90,
      delivered_session_count: 4,
      total_into_battery_kwh: 105.1,
      estimated_into_battery_kwh: 24.1,
      into_battery_session_count: 4,
    };
    const view = render(<DashboardRenderer config={summaryConfig} ctx={defaultCtx} />);
    expect(screen.getByText(/^90(\.0)?$/)).toBeInTheDocument();
    expect(screen.getByText('Into battery 105.1 kWh · 24.1 est.')).toBeInTheDocument();
    expect(screen.getByText(/^90(\.0)? ?%$/)).toBeInTheDocument();
    expect(screen.getByText('1 cycle')).toBeInTheDocument();
    view.unmount();

    // All Rivian-reported: no estimate line. Only estimates: no delivered
    // figure and no efficiency.
    metricMocks.chargingSummary = {
      ...metricMocks.chargingSummary,
      charging_cycles: 3,
      charging_efficiency_pct: null,
      total_delivered_kwh: null,
      delivered_session_count: 0,
      total_into_battery_kwh: 81,
      estimated_into_battery_kwh: null,
      into_battery_session_count: 0,
    };
    render(<DashboardRenderer config={summaryConfig} ctx={defaultCtx} />);
    // No Rivian delivered total: Total Energy falls back to the all-sessions
    // figure, and with nothing estimated the second line is the plain share.
    expect(screen.getByText('Into battery 81.0 kWh')).toBeInTheDocument();
    expect(screen.queryByText(/estimated/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+(\.\d+)? ?%$/)).not.toBeInTheDocument();
    expect(screen.getByText('3 cycles')).toBeInTheDocument();
  });

  it('renders a shared unavailable chip for never-seen vehicle status fields', () => {
    metricMocks.vehicleStatus = {
      service_mode: null,
      field_availability: {
        service_mode: {
          ever_seen: false,
          last_seen_at: null,
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'never_seen',
          reason_code: 'never_seen',
        },
      },
    };

    render(
      <DashboardRenderer
        config={config(false, false, {}, 'service_mode', 'Service Mode')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByTestId('sensor-unavailable-chip')).toHaveTextContent('Unavailable');
  });

  it('shows historical vehicle status values with a last-updated line', () => {
    metricMocks.vehicleStatus = {
      gear_guard_locked: true,
      field_availability: {
        gear_guard_locked: {
          ever_seen: true,
          last_seen_at: '2026-05-05T12:15:00Z',
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'historical',
          reason_code: 'missing_recent_payload',
        },
        gear_guard_video_status: {
          ever_seen: false,
          last_seen_at: null,
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'never_seen',
          reason_code: 'never_seen',
        },
      },
    };

    render(
      <DashboardRenderer
        config={config(false, false, {}, 'gear_guard_locked', 'Gear Guard')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('Locked')).toBeInTheDocument();
    expect(screen.getByText(/Last updated/)).toBeInTheDocument();
  });

  it('shows the OTA stage in words, with the percent while downloading', () => {
    metricMocks.vehicleStatus = { ota_status: 'downloading', ota_download_progress: 42 };
    const view = render(
      <DashboardRenderer config={config(false, false, {}, 'ota_status', 'OTA Status')} ctx={defaultCtx} />
    );
    expect(screen.getByText('Downloading')).toBeInTheDocument();
    expect(screen.getByText('42%')).toBeInTheDocument();
    view.unmount();

    metricMocks.vehicleStatus = { ota_status: 'Scheduled_To_Install' };
    render(<DashboardRenderer config={config(false, false, {}, 'ota_status', 'OTA Status')} ctx={defaultCtx} />);
    expect(screen.getByText('Scheduled to install')).toBeInTheDocument();
  });

  it('says None for the available update when the vehicle reports none', () => {
    metricMocks.vehicleStatus = { ota_status: 'Idle', ota_current_version: '2026.46.0', ota_available_version: null };
    const none = render(
      <DashboardRenderer config={config(false, false, {}, 'ota_available_version', 'Available Update')} ctx={defaultCtx} />
    );
    expect(screen.getByText('None')).toBeInTheDocument();
    none.unmount();

    metricMocks.vehicleStatus = { ota_status: 'Idle', ota_available_version: '0.0.0' };
    const sentinel = render(
      <DashboardRenderer config={config(false, false, {}, 'ota_available_version', 'Available Update')} ctx={defaultCtx} />
    );
    expect(screen.getByText('None')).toBeInTheDocument();
    sentinel.unmount();

    metricMocks.vehicleStatus = {};
    render(<DashboardRenderer config={config(false, false, {}, 'ota_available_version', 'Available Update')} ctx={defaultCtx} />);
    expect(screen.getByTestId('sensor-unavailable-chip')).toHaveTextContent('Unavailable');
  });

  it('shows OTA progress only while downloading or installing', () => {
    metricMocks.vehicleStatus = { ota_status: 'installing', ota_download_progress: 100, ota_install_progress: 63 };
    const installing = render(
      <DashboardRenderer config={config(false, false, {}, 'ota_progress', 'OTA Progress')} ctx={defaultCtx} />
    );
    expect(screen.getByText('63%')).toBeInTheDocument();
    expect(screen.getByText('Installing')).toBeInTheDocument();
    installing.unmount();

    metricMocks.vehicleStatus = { ota_status: 'idle', ota_download_progress: 100 };
    const idle = render(
      <DashboardRenderer config={config(false, false, {}, 'ota_progress', 'OTA Progress')} ctx={defaultCtx} />
    );
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
    expect(screen.queryByText('-')).not.toBeInTheDocument();
    // "No update" is the value, as on OTA Status, not a line under a dash.
    expect(screen.getAllByText('No update')).toHaveLength(1);
    expect(screen.getByText('No update').className).toContain('font-mono');
    idle.unmount();

    metricMocks.vehicleStatus = {};
    render(<DashboardRenderer config={config(false, false, {}, 'ota_progress', 'OTA Progress')} ctx={defaultCtx} />);
    expect(screen.getByTestId('sensor-unavailable-chip')).toHaveTextContent('Unavailable');
  });

  it('keeps a stale OTA chip to one line under the value', () => {
    const seen = {
      ever_seen: true,
      last_seen_at: '2026-12-16T11:00:00Z',
      latest_event_at: '2026-12-17T00:00:00Z',
      availability: 'historical',
      reason_code: 'missing_recent_payload',
    };
    metricMocks.vehicleStatus = {
      ota_status: 'downloading',
      ota_download_progress: 42,
      field_availability: {
        ota_status: seen,
        ota_download_progress: seen,
        ota_install_progress: seen,
      },
    } as never;
    render(<DashboardRenderer config={config(false, false, {}, 'ota_progress', 'OTA Progress')} ctx={defaultCtx} />);
    expect(screen.getByText('42%')).toBeInTheDocument();
    expect(screen.getAllByText(/Last updated/)).toHaveLength(1);
    expect(screen.getByText(/Downloading · Last updated/)).toBeInTheDocument();
  });

  it('renders composite window status when at least one field is current', () => {
    metricMocks.vehicleStatus = {
      window_fl_closed: true,
      window_fr_closed: false,
      window_rl_closed: true,
      window_rr_closed: true,
      field_availability: {
        window_fl_closed: {
          ever_seen: true,
          last_seen_at: '2026-05-07T00:00:00Z',
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'current',
          reason_code: null,
        },
        window_fr_closed: {
          ever_seen: true,
          last_seen_at: '2026-05-07T00:00:00Z',
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'current',
          reason_code: null,
        },
        window_rl_closed: {
          ever_seen: true,
          last_seen_at: '2026-05-06T22:00:00Z',
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'historical',
          reason_code: 'missing_recent_payload',
        },
        window_rr_closed: {
          ever_seen: true,
          last_seen_at: '2026-05-06T22:00:00Z',
          latest_event_at: '2026-05-07T00:00:00Z',
          availability: 'historical',
          reason_code: 'missing_recent_payload',
        },
      },
    };

    render(
      <DashboardRenderer
        config={config(false, false, {}, 'window_status', 'Windows')}
        ctx={defaultCtx}
      />
    );

    expect(screen.getByText('1 open')).toBeInTheDocument();
  });

  it('counts the R2 rear window only when the vehicle reports it', () => {
    const current = {
      ever_seen: true,
      last_seen_at: '2026-05-07T00:00:00Z',
      latest_event_at: '2026-05-07T00:00:00Z',
      availability: 'current',
      reason_code: null,
    };
    metricMocks.vehicleStatus = {
      window_fl_closed: true,
      window_fr_closed: true,
      window_rl_closed: true,
      window_rr_closed: true,
      window_rear_closed: false,
      field_availability: {
        window_fl_closed: current,
        window_fr_closed: current,
        window_rl_closed: current,
        window_rr_closed: current,
        window_rear_closed: current,
      },
    };

    const { unmount } = render(
      <DashboardRenderer
        config={config(false, false, {}, 'window_status', 'Windows')}
        ctx={defaultCtx}
      />
    );
    expect(screen.getByText('1 open')).toBeInTheDocument();
    unmount();

    metricMocks.vehicleStatus = { ...metricMocks.vehicleStatus, window_rear_closed: null };
    render(
      <DashboardRenderer
        config={config(false, false, {}, 'window_status', 'Windows')}
        ctx={defaultCtx}
      />
    );
    expect(screen.getByText('Closed')).toBeInTheDocument();
  });
});

describe('splitValueUnit', () => {
  it.each([
    ['1,211.3 kWh', { amount: '1,211.3', unit: 'kWh' }],
    ['2.4 mi/kWh', { amount: '2.4', unit: 'mi/kWh' }],
    ['27 mi', { amount: '27', unit: 'mi' }],
    ['62 °F', { amount: '62', unit: '°F' }],
    ['-3.5 kW', { amount: '-3.5', unit: 'kW' }],
  ])('splits %s into its amount and unit', (value, parts) => {
    expect(splitValueUnit(value)).toEqual(parts);
  });

  it.each(['44%', '$202.90', '14h 6m', '23m', '—', 'Closed', 'Level 2', '2 of 3'])(
    'keeps %s whole',
    (value) => {
      expect(splitValueUnit(value)).toBeNull();
    },
  );
});

describe('valueWidthEm', () => {
  it('counts a figure at 0.6em a character and its smaller unit at 0.36em', () => {
    // "1,211.3" is 7 characters; " kWh" is 4 at the unit's size.
    expect(valueWidthEm('1,211.3 kWh')).toBeCloseTo(7 * 0.6 + 4 * 0.36);
    expect(valueWidthEm('38 psi')).toBeCloseTo(2 * 0.6 + 4 * 0.36);
  });

  it('counts a value without a unit at full width', () => {
    expect(valueWidthEm('$202.90')).toBeCloseTo(7 * 0.6);
    expect(valueWidthEm('Invalid Sensor')).toBeCloseTo(14 * 0.6);
  });

  it('lets a short reading fit where a long one must shrink', () => {
    // A 124px-wide chip holds "38 psi" at the 30px ceiling but not "1,211.3 kWh".
    expect(124 / valueWidthEm('38 psi')).toBeGreaterThan(30);
    expect(124 / valueWidthEm('1,211.3 kWh')).toBeLessThan(30);
  });
});

describe('SensorChipValue', () => {
  it('falls back to the default size for a stored size it does not know', () => {
    // Widget options are stored untyped, so an imported dashboard can carry any size.
    render(
      <SensorChipValue toneClass="text-fg" size={'xl' as unknown as 'md'}>
        38 psi
      </SensorChipValue>,
    );
    const value = screen.getByText('38 psi');
    expect(value.parentElement?.className).toContain('text-[clamp(1.125rem,15cqi,1.5rem)]');
  });
});
