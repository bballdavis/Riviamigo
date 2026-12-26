import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Native <select> stand-in so the editor's pickers can be driven in jsdom.
vi.mock('@riviamigo/ui/primitives', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/ui/primitives')>();
  const mock = await import('./mockPrimitives');
  return { ...actual, SelectPicker: mock.SelectPicker };
});

const mocks = vi.hoisted(() => ({
  health: null as null | Record<string, unknown>,
  charging: null as null | Record<string, unknown>,
  status: null as null | Record<string, unknown>,
  liveSession: null as null | Record<string, unknown>,
  metric: null as null | { value: number | null; unit: string | null; label: string; ts: string },
}));

vi.mock('@riviamigo/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@riviamigo/hooks')>();
  return {
    ...actual,
    useMetricValue: () => ({ data: mocks.metric }),
    useMetricSeries: () => ({ data: [] }),
    useMetricBatch: (_vehicleId: string | null, metrics: Array<{ metric: string }> | undefined) => ({
      data: {
        values: mocks.metric ? (metrics ?? []).map(({ metric }) => ({ metric, ...mocks.metric })) : [],
        series: (metrics ?? []).map(({ metric }) => ({ metric, points: [{ ts: '2026-05-02T00:00:00Z', value: 1 }] })),
        bucket: 'day',
        max_points: 96,
      },
      isFetching: false,
    }),
    useEfficiencySummary: () => ({ data: undefined, isLoading: false }),
    useBatteryHealth: () => ({ data: mocks.health, isLoading: false }),
    useChargingSummary: () => ({ data: mocks.charging, isLoading: false, isFetching: false }),
    useChargingSummaryDetails: () => ({ data: undefined, isError: false }),
    useCurrentVehicleStatus: () => ({ data: mocks.status, isLoading: false }),
    useLiveSession: () => ({ data: mocks.liveSession, isLoading: false }),
    useMetricCatalog: () => ({ data: [] }),
  };
});

import { DashboardRenderer, getAllWidgets, type DashboardConfig } from '@riviamigo/dashboards';
import { formatCurrency, formatKwh, formatMiles, formatTemp, getUnitPreferences, setUnitPreferences, setUnitSystem } from '@riviamigo/ui/lib/utils';
import { WidgetEditForm } from '../../../../packages/dashboards/src/editor/WidgetEditForm';
import type { WidgetInstance } from '../../../../packages/dashboards/src/schema';
import { exportDashboardYaml, importDashboardYaml } from '../../../../packages/dashboards/src/yaml';
import { formatMetricValue, resolveTemplate } from '../../../../packages/dashboards/src/widgets/sensor/sensorValueResolution';
import { registerTripsInStore, toggleTripSelection } from '../../../../packages/dashboards/src/widgets/table/tripSelectionStore';

const initialUnits = getUnitPreferences();

const ctx = { vehicleId: 'vehicle-1', from: '2026-05-01', to: '2026-05-07' };

function widget(
  definitionId: string,
  options: Record<string, unknown> = {},
  componentType: WidgetInstance['componentType'] = 'sensor',
): WidgetInstance {
  return { id: 'd9000009-0000-0000-0000-000000000001', componentType, definitionId, options, layout: { x: 0, y: 0, w: 3, h: 2 } };
}

function dashboard(card: WidgetInstance): DashboardConfig {
  return {
    schemaVersion: 2,
    id: '00000000-0000-0000-0000-000000000097',
    slug: 'decimals-test',
    name: 'Decimals Test',
    isDefault: false,
    isLocked: false,
    ownerId: null,
    controls: { dateRange: true },
    widgets: [card],
  };
}

function show(card: WidgetInstance) {
  return render(<DashboardRenderer config={dashboard(card)} ctx={ctx} />);
}

function text() {
  return document.body.textContent ?? '';
}

const health = {
  usable_now_kwh: 120,
  usable_new_kwh: 135,
  battery_health_pct: 93.25,
  estimated_degradation_pct: 6.75,
  charging_cycles: 0,
  charging_cycles_exact: 0.7,
  charge_count: 3,
  total_energy_added_kwh: 94.5,
  total_energy_used_kwh: 100,
  charging_efficiency_pct: 94.5,
};

const charging = {
  session_count: 3,
  total_energy_kwh: 100,
  total_cost_usd: 12,
  home_kwh: 60,
  away_kwh: 40,
  unknown_location_kwh: 0,
  ac_kwh: 60,
  dc_kwh: 40,
  charging_cycles: 1,
  charging_cycles_exact: 1,
  charging_efficiency_pct: 90,
  max_charge_rate_kw: 150,
  max_charge_limit_pct: 80,
  delivered_session_count: 2,
};

beforeEach(() => {
  setUnitSystem('imperial');
  mocks.health = { ...health };
  mocks.charging = { ...charging };
  mocks.status = null;
  mocks.liveSession = null;
  mocks.metric = null;
});

afterEach(() => setUnitPreferences(initialUnits));

describe('formatters with decimals', () => {
  it('keeps their own form without them', () => {
    expect(formatMiles(143)).toBe('143 mi');
    expect(formatKwh(143)).toBe('143.0 kWh');
    expect(formatCurrency(12)).toBe('$12.00');
    expect(formatTemp(20)).toBe('68 F');
    expect(formatMetricValue(143, undefined)).toBe('143');
    expect(formatMetricValue(0.44, '%')).toBe('0.4%');
  });

  it.each([
    ['imperial', 'mi', 143, '143.0 mi'],
    ['metric', 'mi', 100, '160.9 km'],
    ['imperial', 'Wh/mi', 400, '2.5 mi/kWh'],
    ['metric', 'Wh/mi', 400, '4.0 km/kWh'],
    ['imperial', 'C', 20, '68.0 F'],
    ['metric', 'C', 20, '20.0 C'],
    ['metric', 'C', -0.04, '0.0 C'],
    ['metric', 'C', -0.06, '-0.1 C'],
    ['imperial', 'psi', 48, '48.0 psi'],
    ['metric', 'psi', 48, '330.9 kPa'],
    ['imperial', 'mph', 30, '30.0 mph'],
    ['metric', 'mph', 30, '48.3 km/h'],
    ['imperial', 'm', 10, '32.8 ft'],
    ['metric', 'm', 10, '10.0 m'],
  ] as const)('fixes one decimal under %s units for %s', (system, unit, value, expected) => {
    setUnitSystem(system);
    expect(formatMetricValue(value, unit, 1)).toBe(expected);
  });

  it('fixes money and plain numbers at the chosen places', () => {
    expect(formatMetricValue(12.345, 'USD', 0)).toBe('$12');
    expect(formatMetricValue(12, 'USD', 1)).toBe('$12.0');
    expect(formatMetricValue(143, null, 2)).toBe('143.00');
    expect(formatMetricValue(null, 'mi', 2)).toBe('-');
    expect(formatMetricValue(-0.4, 'C', 0)).toBe('31 F');
  });

  it('keeps counts and explicit whole figures whole in templates', () => {
    const values = { session_count: 3, charging_cycles: 1, total_kwh: 5 };
    expect(resolveTemplate('[session_count:plural:session:sessions]', values, 2)).toBe('3 sessions');
    expect(resolveTemplate('[charging_cycles:plural:cycle:cycles]', values, 1)).toBe('1.0 cycles');
    expect(resolveTemplate('[charging_cycles:plural:cycle:cycles]', values, 0)).toBe('1 cycle');
    expect(resolveTemplate('[total_kwh:int] / [total_kwh:number]', values, 2)).toBe('5 / 5.00');
    expect(resolveTemplate('[charging_cycles:int] of [charging_cycles:number]', { charging_cycles: 0.7 }, 1)).toBe('0 of 0.7');
  });
});

describe('charge cycle cards', () => {
  it.each([
    [undefined, '0'],
    [0, '0'],
    [1, '0.7'],
    [2, '0.70'],
    ['1', '0'],
    [3, '0.700'],
    [4, '0'],
    [-1, '0'],
    [1.5, '0'],
  ])('shows the Battery card with decimals %s as %s', (decimals, expected) => {
    show(widget('charging_cycles_health', decimals === undefined ? {} : { decimals }));
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('falls back to the rounded figure when the API has no exact one', () => {
    const { charging_cycles_exact: _exact, ...older } = health;
    mocks.health = { ...older, charging_cycles: 143 };
    show(widget('charging_cycles_health', { decimals: 1 }));
    expect(screen.getByText('143.0')).toBeInTheDocument();
  });

  it('leaves a charge count standing in for missing cycles whole', () => {
    mocks.health = { ...health, charging_cycles: null, charging_cycles_exact: null };
    show(widget('charging_cycles_health', { decimals: 2 }));
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it.each([[0.7, '0.7 cycles'], [1, '1.0 cycles']])('writes %s cycles on the Charges card', (exact, line) => {
    mocks.charging = { ...charging, charging_cycles: Math.floor(exact), charging_cycles_exact: exact };
    show(widget('charging_cycles_summary', { decimals: 1 }));
    expect(screen.getByText(line)).toBeInTheDocument();
    // The session count is a true count.
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('keeps the rounded line on the Charges card without decimals', () => {
    mocks.charging = { ...charging, charging_cycles: 0, charging_cycles_exact: 0.7 };
    show(widget('charging_cycles_summary'));
    expect(screen.getByText('0 cycles')).toBeInTheDocument();
  });

  it('shows a dash when there is nothing to count', () => {
    mocks.health = null;
    show(widget('charging_cycles_health', { decimals: 1 }));
    expect(screen.getByText('-')).toBeInTheDocument();
  });

  it.each([
    ['charging_cycles_health', 'Charging Cycles', '0.7', 'regardless of date range.'],
    ['charging_cycles_summary', 'Charges', '3', 'in the date range shown on the page.'],
  ])('explains a cycle in the popup of %s, with the card\'s figure', (definitionId, title, figure, ending) => {
    // Cards added before the text existed stored an empty one.
    show(widget(definitionId, { decimals: 1, helpText: '' }));
    const mark = screen.getByRole('button', { name: `About ${title}` });
    fireEvent.click(mark, { detail: 0 });
    const popup = screen.getByRole('tooltip');
    expect(popup).toHaveTextContent("One cycle is one full battery's worth of energy. For example, four charges of 25% each make one cycle.");
    expect(popup).toHaveTextContent(ending);
    expect(popup).toHaveTextContent(figure);
  });
});

describe('other sensor chip figures', () => {
  it('applies to the main and inline values, in km', () => {
    setUnitSystem('metric');
    mocks.status = { range_miles: 100, battery_level: 50 };
    show(widget('max_range', { decimals: 2 }));
    expect(text()).toContain('321.87');
    expect(text()).toContain('/345.17 km');
  });

  it('applies to the secondary line', () => {
    show(widget('charging_home_share', { decimals: 2 }));
    expect(screen.getByText('Home 60.00 kWh / Away 40.00 kWh')).toBeInTheDocument();
    expect(text()).toContain('60.00%');
  });

  it.each([
    ['trip_miles', '3.25'],
    ['total_trips', '2'],
  ])('applies to a trip selection on %s, and leaves a count whole', (definitionId, figure) => {
    mocks.metric = { value: 12, unit: 'mi', label: 'Miles', ts: '2026-05-07T00:00:00Z' };
    // Closing a dashboard drops the selection, so each card makes its own.
    registerTripsInStore([{ id: 'a', distance_mi: 1.25 }, { id: 'b', distance_mi: 2 }] as never);
    show(widget(definitionId, { decimals: 2, tripSelectionAware: true }));
    act(() => {
      toggleTripSelection('a');
      toggleTripSelection('b');
    });
    expect(screen.getByText('2 trips selected')).toBeInTheDocument();
    expect(document.body.querySelector('[data-testid="sensor-chip"] .font-mono')).toHaveTextContent(figure);
    expect(text()).not.toContain('2.00');
  });

  it('keeps a metric count whole', () => {
    mocks.metric = { value: 12, unit: null, label: 'Sessions', ts: '2026-05-07T00:00:00Z' };
    show(widget('charging_sessions', { decimals: 2 }));
    expect(screen.getByText('12')).toBeInTheDocument();
  });
});

describe('other cards', () => {
  it.each([
    ['charging_cycles', undefined, '3'],
    ['charging_cycles', 1, '0.7'],
    ['charge_count', 1, '0.7 cycles'],
    ['charge_count', undefined, '0 cycles'],
    ['health_pct', 2, '93.25%'],
  ])('reads battery card %s with decimals %s', (definitionId, decimals, expected) => {
    show(widget(definitionId, decimals === undefined ? {} : { decimals }, 'battery'));
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it.each([
    ['charging_cycles', undefined, '0'],
    ['charging_cycles', 1, '0.7'],
    ['total_cost', 0, '$12'],
    ['total_energy', 2, '100.00 kWh'],
  ])('reads charging card %s with decimals %s', (definitionId, decimals, expected) => {
    mocks.charging = { ...charging, charging_cycles: 0, charging_cycles_exact: 0.7 };
    show(widget(definitionId, decimals === undefined ? {} : { decimals }, 'charging'));
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('applies to the live charging figures', () => {
    mocks.status = { charger_state: 'charging', battery_level: 50 };
    mocks.liveSession = { power_kw: 11, soc_pct: 50.25, energy_kwh: 5, time_remaining_min: 90 };
    show(widget('overview.live.charging', { decimals: 1 }, 'custom'));
    expect(screen.getByText('11.0 kW')).toBeInTheDocument();
    expect(screen.getByText('5.0 kWh')).toBeInTheDocument();
    expect(screen.getByText('1h 30m')).toBeInTheDocument();
  });

  it('applies to the network breakdown, but not to its session counts', () => {
    mocks.charging = {
      ...charging,
      network_breakdown: [{ network_vendor: 'Rivian', session_count: 4, energy_kwh: 50, cost_usd: 10, free_sessions: 0 }],
    };
    show(widget('charging.network_breakdown', { decimals: 2 }, 'custom'));
    expect(screen.getByText('50.00 kWh')).toBeInTheDocument();
    expect(screen.getByText('$10.00')).toBeInTheDocument();
    expect(screen.getByText('100.00%')).toBeInTheDocument();
    expect(screen.getByText('4 sessions')).toBeInTheDocument();
  });
});

describe('the Decimals setting', () => {
  function edit(card: WidgetInstance) {
    const onChange = vi.fn();
    render(<WidgetEditForm widget={card} onChange={onChange} onClose={() => undefined} />);
    return onChange;
  }

  it('saves a choice and clears it for Automatic', () => {
    const onChange = edit(widget('charging_cycles_health', { decimals: 1 }));
    const picker = screen.getByLabelText('Decimals');
    expect(picker).toHaveValue('1');
    fireEvent.change(picker, { target: { value: '2' } });
    expect(onChange.mock.lastCall?.[0].options.decimals).toBe(2);
    fireEvent.change(picker, { target: { value: 'auto' } });
    expect(onChange.mock.lastCall?.[0].options).not.toHaveProperty('decimals');
  });

  it('reads an invalid stored value as Automatic', () => {
    edit(widget('charging_cycles_health', { decimals: 7 }));
    expect(screen.getByLabelText('Decimals')).toHaveValue('auto');
  });

  it('is offered on every card with figures, and only there', () => {
    const without = getAllWidgets()
      .filter((def) => def.componentType !== 'chart')
      .filter((def) => !def.supportsDecimals?.(widget(def.definitionId, def.defaultOptions, def.componentType)))
      .map((def) => `${def.componentType}:${def.definitionId}`)
      .sort();
    expect(without).toEqual([
      'charging:sessions',
      'custom:charging.departure.schedules',
      'custom:charging.schedule.editor',
      'custom:charging.sessions.table',
      'custom:overview.warnings',
      'custom:trips.map',
      'custom:trips.stat',
      'custom:trips.table',
      ...[
        'alarm_status', 'avg_trip_duration', 'brake_fluid_warning', 'cabin_precon', 'charge_port_open',
        'charger_derate_active', 'charging_free_sessions', 'charging_sessions', 'charging_sessions_summary',
        'defrost_active', 'gear_guard_locked', 'hv_thermal', 'ota_available_version', 'ota_current_version',
        'ota_progress', 'ota_status', 'pet_mode', 'seat_fl_heat', 'seat_fl_vent', 'seat_fr_heat', 'seat_fr_vent',
        'seat_rl_heat', 'seat_rr_heat', 'service_mode', 'steering_wheel_heat', 'tonneau_status', 'total_trips',
        'twelve_volt_health', 'window_status', 'wiper_fluid_warning',
      ].map((id) => `sensor:${id}`),
    ]);
  });

  it('follows the Charges card: offered while it has its cycles line', () => {
    edit(widget('charge_count', { inlineSecondaryTemplate: '' }));
    expect(screen.queryByLabelText('Decimals')).not.toBeInTheDocument();
  });

  it('survives a YAML export and import', () => {
    const config = dashboard(widget('charging_cycles_health', { decimals: 0 }));
    const imported = importDashboardYaml(exportDashboardYaml(config));
    expect(imported.widgets[0]?.options?.decimals).toBe(0);
  });
});
