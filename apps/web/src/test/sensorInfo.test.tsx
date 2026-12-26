import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BatteryHealthSummary, EfficiencySummary, VehicleStatus } from '@riviamigo/types';
import { InfoCard } from '@riviamigo/ui/primitives';
import { getUnitPreferences, setUnitPreferences } from '@riviamigo/ui/lib/utils';
import { presentVehicleStatusDefinition } from '@riviamigo/ui/lib/vehicleStatus';
import { SensorChipCard } from '../../../../packages/dashboards/src/widgets/sensor/SensorChipCard';
import { getSensorDefinition } from '../../../../packages/dashboards/src/widgets/sensor/sensorDefinitions';
import { batteryHealthReason } from '../../../../packages/dashboards/src/widgets/sensor/missingValueReasons';
import { buildSensorInfo, type SensorInfoInput } from '../../../../packages/dashboards/src/widgets/sensor/sensorInfo';

const initialUnits = getUnitPreferences();
afterEach(() => setUnitPreferences(initialUnits));

const summary: EfficiencySummary = {
  avg: 400, p10: 300, p90: 500, total_miles: 57, efficiency_miles: 57, coverage_percent: 100,
  overall: { wh_per_mi: 1368, energy_used_kwh: 78, miles: 57 },
};

function input(definitionId: string, metric: string | null, over: Partial<SensorInfoInput> = {}): SensorInfoInput {
  const definition = getSensorDefinition(definitionId);
  return {
    title: definition?.title ?? definitionId,
    definition,
    options: {
      dataSource: definition?.dataSource ?? 'metric',
      valuePath: definition?.valuePath ?? '',
      fallbackValuePath: definition?.fallbackValuePath ?? '',
      valueFormula: definition?.valueFormula ?? '',
      helpText: definition?.helpText ?? '',
      chartType: 'none',
    },
    metric,
    displayValue: '1.2 mi/kWh',
    missing: false,
    load: 'loaded',
    range: true,
    tagFiltered: false,
    selectedTrips: 0,
    efficiency: summary,
    charging: null,
    health: null,
    status: null,
    updated: null,
    ...over,
  };
}

function text(value: SensorInfoInput) {
  const info = buildSensorInfo(value);
  if (!info) return null;
  const { container, unmount } = render(<InfoCard info={{ ...info, title: value.title }} />);
  const result = container.textContent ?? '';
  unmount();
  return result;
}

describe('efficiency popups follow the selected unit', () => {
  it.each([
    ['miles', 'distance_per_energy', 'Miles driven ÷ estimated battery energy used, across all trips in this range.', 'Miles driven for all the energy', 'Share of miles', 'average efficiency.', '57 mi'],
    ['miles', 'energy_per_distance', 'Estimated battery energy used ÷ miles driven, across all trips in this range.', '÷ miles driven.', 'Share of miles', 'average consumption.', '57 mi'],
    ['kilometers', 'distance_per_energy', 'Kilometers driven ÷ estimated battery energy used, across all trips in this range.', 'Kilometers driven for all the energy', 'Share of kilometers', 'average efficiency.', '91.7 km'],
    ['kilometers', 'energy_per_distance', 'Estimated battery energy used ÷ kilometers driven, across all trips in this range.', '÷ kilometers driven.', 'Share of kilometers', 'average consumption.', '91.7 km'],
  ] as const)('%s, %s', (distance_unit, efficiency_display, average, overall, share, named, miles) => {
    setUnitPreferences({ ...initialUnits, distance_unit, efficiency_display });
    const avg = text(input('avg_efficiency', 'avg_efficiency'));
    expect(avg).toContain(average);
    expect(avg).toContain(`Based on ${miles} of ${miles} driven`);
    expect(avg).toContain('Longer trips count for more.');
    const all = text(input('overall_efficiency', null));
    expect(all).toContain(overall);
    expect(all).toContain(`78.0 kWh used over ${miles}`);
    const coverage = text(input('efficiency_coverage', null));
    expect(coverage).toContain(share);
    expect(coverage).toContain(named);
  });

  it('keeps text someone wrote for a card', () => {
    const own = input('avg_efficiency', 'avg_efficiency');
    expect(text({ ...own, options: { ...own.options, helpText: 'My own words' } })).toContain('My own words');
  });
});

describe('why a value is missing', () => {
  const dash = { missing: true, displayValue: '-' };
  const plain = (over: Partial<SensorInfoInput> = {}) => text(input('total_miles', 'total_miles', { ...dash, ...over }));

  it('has nothing to say about a plain value', () => {
    expect(buildSensorInfo(input('total_miles', 'total_miles'))).toBeNull();
  });

  it('separates loading, not loaded, and no value', () => {
    expect(plain({ load: 'loading' })).toContain('Still loading.');
    expect(plain({ load: 'absent' })).toContain("hasn't loaded");
    expect(plain()).toContain('There is no value for this in the selected date range.');
    expect(plain({ range: false })).toContain('There is no value for this yet.');
  });

  it('names what an efficiency figure lacks', () => {
    const avg = (efficiency: EfficiencySummary) => text(input('avg_efficiency', 'avg_efficiency', { ...dash, efficiency }));
    expect(avg({ ...summary, total_miles: 0, efficiency_miles: 0 })).toContain('No distance was driven in this period.');
    expect(avg({ ...summary, efficiency_miles: 0 })).toContain('None of the 57 mi driven has enough battery data');
  });

  it('says how many towing miles are left out, and when that is all of them', () => {
    const towing = { trip_count: 2, miles: 40, avg_wh_per_mi: 800 };
    const avg = text(input('avg_efficiency', 'avg_efficiency', { efficiency: { ...summary, towing } }));
    expect(avg).toMatch(/40.*driven with a trailer on 2 trips are left out, at /);
    const onlyTowing = { ...summary, total_miles: 0, efficiency_miles: 0, towing };
    expect(text(input('avg_efficiency', 'avg_efficiency', { ...dash, efficiency: onlyTowing }))).toContain('Every trip in this period had a trailer');
  });

  it('says gross consumption is missing for want of regen, unless net is missing too', () => {
    const gross = (over: Partial<SensorInfoInput>) => text(input('avg_gross_efficiency', 'avg_gross_efficiency', { ...dash, ...over }));
    expect(gross({})).toContain("The vehicle hasn't reported regen for these dates.");
    expect(gross({})).not.toContain('no readings');
    expect(gross({ tagFiltered: true })).toContain("hasn't reported regen for these dates on trips that match the tag filter.");
    expect(gross({ range: false })).toContain("The vehicle hasn't reported regen yet.");
    expect(gross({ efficiency: { ...summary, total_miles: 0, efficiency_miles: 0 } })).toContain('No distance was driven in this period.');
    expect(gross({ load: 'loading', efficiency: null })).toContain('Still loading.');
  });

  it('explains average speed, and says when there are no trips', () => {
    const speed = (over: Partial<SensorInfoInput>) => text(input('avg_trip_speed_mph', 'avg_trip_speed_mph', over));
    expect(speed({ displayValue: '38 mph' })).toContain("Distance driven ÷ total trip time, stops included, so it's lower than your cruising speed.");
    expect(speed({ displayValue: '38 mph' })).not.toContain('no trips');
    expect(speed(dash)).toContain('There are no trips in the selected date range to work out a speed from.');
    expect(speed({ ...dash, tagFiltered: true })).toContain('that match the tag filter');
  });

  it('names the tag filter only for figures it applies to', () => {
    expect(plain({ tagFiltered: true })).toContain('and tag filter');
    expect(text(input('energy_charged', 'energy_charged', { ...dash, tagFiltered: true }))).not.toContain('tag filter');
  });

  it('says when the only reading is from outside the range', () => {
    expect(text(input('speed_mph', 'speed_mph', { ...dash, outsideRange: true }))).toContain('The latest reading is from outside the selected date range.');
  });

  it('does not call a reported 0% battery level missing', () => {
    const health = { usable_now_kwh: 120, usable_new_kwh: 131 } as BatteryHealthSummary;
    const range = (status: Partial<VehicleStatus>) => batteryHealthReason('status.range_miles', health, status as VehicleStatus);
    expect(range({ range_miles: 0, battery_level: 0 })).toBe("This can't be worked out while the battery is at 0%.");
    expect(range({ range_miles: 100, battery_level: null })).toContain('current battery level');
  });

  it('names what a battery figure lacks', () => {
    const health = { usable_now_kwh: null, usable_new_kwh: 131, battery_health_pct: null } as BatteryHealthSummary;
    expect(text(input('battery_health_pct', null, { ...dash, health }))).toContain('no battery capacity readings from the last 30 days');
  });

  it('says when a live reading was never stored, and when only its status is missing', () => {
    const status = {
      field_availability: { ota_status: { ever_seen: false, last_seen_at: null, latest_event_at: null, availability: 'never_seen', reason_code: null } },
    } as unknown as VehicleStatus;
    expect(text(input('ota_status', null, { ...dash, displayValue: 'Unavailable', status }))).toMatch(/OTA Status/);
    expect(text(input('brake_fluid_warning', null, { ...dash, status: null }))).toContain("the vehicle's status hasn't loaded");
    expect(text(input('brake_fluid_warning', null, { ...dash, status }))).toContain('The latest vehicle status has no value for');
  });
});

it.each([['off', 'Nominal'], ['undefined', 'Nominal'], ['thermal_runaway', 'Thermal Runaway']])('reads thermal state "%s" as %s, like the Health page', (hv_thermal_event, label) => {
  expect(presentVehicleStatusDefinition('hv_thermal', { hv_thermal_event } as VehicleStatus).label).toBe(label);
});

describe('SensorChipCard', () => {
  it('keeps keyboard focus on its link when an explanation arrives or goes', () => {
    const card = (info: { meaning: string } | null) => (
      <SensorChipCard title="Range" icon="battery" accentBorder={false} value="1" info={info}
        link={{ label: 'Show Range chart', onActivate: go }} />
    );
    const go = vi.fn();
    const { rerender } = render(card(null));
    const link = screen.getByRole('button', { name: 'Show Range chart' });
    link.focus();
    rerender(card({ meaning: 'Meaning' }));
    expect(link).toHaveFocus();
    rerender(card(null));
    expect(link).toHaveFocus();
    fireEvent.click(link, { detail: 1 });
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('shows the full title in the popup and one "i", with or without a link', () => {
    render(
      <SensorChipCard title="A very long title" icon="battery" accentBorder={false} value="1" info={{ meaning: 'Meaning' }}
        link={{ label: 'Show Trip History', openLabel: 'Open Trip History', onActivate: vi.fn() }} />,
    );
    const mark = screen.getByRole('button', { name: 'About A very long title' });
    fireEvent.pointerDown(mark, { pointerType: 'touch' });
    fireEvent.click(mark, { detail: 1 });
    expect(screen.getByRole('dialog', { name: 'A very long title' })).toHaveTextContent('A very long title');
    expect(screen.getByRole('button', { name: 'Open Trip History' })).toBeInTheDocument();
    expect(screen.getAllByTestId('info-mark')).toHaveLength(1);
  });
});
