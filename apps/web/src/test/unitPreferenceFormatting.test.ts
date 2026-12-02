import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getTireHealthLegend } from '@riviamigo/ui/lib/vehicleTires';
import { setUnitPreferences, type UnitPreferences } from '@riviamigo/ui/lib/utils';
import { formatMetricValue } from '../../../../packages/dashboards/src/widgets/sensor/sensorValueResolution';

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

beforeEach(() => {
  window.localStorage.clear();
  setUnitPreferences(imperialPreferences, { suppressEvent: true });
});

afterEach(() => {
  window.localStorage.clear();
});

describe('sensor value formatting by stored unit', () => {
  it('shows a stored km value in miles under imperial preferences', () => {
    expect(formatMetricValue(10, 'km')).toBe('6 mi');
  });

  it('shows a stored km value in km under metric preferences', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    expect(formatMetricValue(10, 'km')).toBe('10.0 km');
  });

  it('converts stored miles to km under metric preferences', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    expect(formatMetricValue(100, 'mi')).toBe('160.9 km');
  });

  it('converts a stored altitude in meters to feet under imperial preferences', () => {
    expect(formatMetricValue(12, 'm')).toBe('39 ft');
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    expect(formatMetricValue(12, 'm')).toBe('12 m');
  });
});

describe('tire health legend', () => {
  it('reads the bands in psi under imperial preferences', () => {
    const [green, yellow, red] = getTireHealthLegend(40);
    expect(green?.rangeLabel).toBe('38+ psi');
    expect(yellow?.rangeLabel).toBe('35-37 psi');
    expect(red?.rangeLabel).toBe('<=34 psi');
    expect(green?.detail).toBe('Within 2 psi of target or above it');
  });

  it('reads the same bands in kPa under metric preferences', () => {
    setUnitPreferences(metricPreferences, { suppressEvent: true });
    const [green, yellow, red] = getTireHealthLegend(40);
    expect(green?.rangeLabel).toBe('262+ kPa');
    expect(yellow?.rangeLabel).toBe('241-255 kPa');
    expect(red?.rangeLabel).toBe('<=234 kPa');
    expect(green?.detail).toBe('Within 14 kPa of target or above it');
  });
});
