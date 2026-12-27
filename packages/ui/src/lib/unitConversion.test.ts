// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertForDisplay, convertFromDisplay, displayLimit, resolveDisplayUnit } from './unitConversion';
import { setUnitPreferences, type UnitPreferences } from './utils';

const imperial: UnitPreferences = {
  mode: 'imperial',
  distance_unit: 'miles',
  speed_unit: 'mph',
  temperature_unit: 'fahrenheit',
  pressure_unit: 'psi',
  altitude_unit: 'feet',
  place_radius_unit: 'feet',
  efficiency_display: 'distance_per_energy',
};
const metric: UnitPreferences = {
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
  setUnitPreferences(imperial, { suppressEvent: true });
});
afterEach(() => window.localStorage.clear());

describe('resolveDisplayUnit', () => {
  it('converts stored imperial units to metric', () => {
    expect(resolveDisplayUnit('mi', metric).unit).toBe('km');
    expect(resolveDisplayUnit('mi', metric).convert(10)).toBeCloseTo(16.09344);
    expect(resolveDisplayUnit('mph', metric).unit).toBe('km/h');
    expect(resolveDisplayUnit('mph', metric).convert(60)).toBeCloseTo(96.56);
    expect(resolveDisplayUnit('psi', metric).unit).toBe('kPa');
    expect(resolveDisplayUnit('psi', metric).convert(48)).toBeCloseTo(330.95, 1);
    expect(resolveDisplayUnit('Wh/mi', metric).unit).toBe('Wh/km');
    expect(resolveDisplayUnit('Wh/mi', metric).convert(400)).toBeCloseTo(248.55, 1);
    expect(resolveDisplayUnit('USD/mi', metric).unit).toBe('USD/km');
    expect(resolveDisplayUnit('USD/mi', metric).convert(0.1)).toBeCloseTo(0.0621, 4);
    expect(convertFromDisplay(0.0621, 'USD/mi', metric)).toBeCloseTo(0.1, 3);
  });

  it('converts stored metric units to imperial', () => {
    expect(resolveDisplayUnit('C', imperial).unit).toBe('°F');
    expect(resolveDisplayUnit('C', imperial).convert(20)).toBeCloseTo(68);
    expect(resolveDisplayUnit('m', imperial).unit).toBe('ft');
    expect(resolveDisplayUnit('m', imperial).convert(100)).toBeCloseTo(328.084);
    expect(resolveDisplayUnit('km', imperial).convert(16.09344)).toBeCloseTo(10);
  });

  it('is identity for a unit that already matches the preference', () => {
    expect(resolveDisplayUnit('km', metric).convert(42)).toBe(42);
    expect(resolveDisplayUnit('mi/kWh', imperial).convert(3.2)).toBe(3.2);
    expect(resolveDisplayUnit('°C', metric)).toMatchObject({ unit: '°C', quantity: 'temperature' });
  });

  it('follows each family of a custom mix', () => {
    const custom = { ...imperial, mode: 'custom' as const, speed_unit: 'kmh' as const };
    expect(resolveDisplayUnit('mi', custom).unit).toBe('mi');
    expect(resolveDisplayUnit('mph', custom).unit).toBe('km/h');
  });

  it('passes unknown units through unchanged', () => {
    for (const unit of ['%', 'kW', 'kWh', 'min', undefined]) {
      const display = resolveDisplayUnit(unit, metric);
      expect(display.quantity).toBeNull();
      expect(display.unit).toBe(unit);
      expect(display.convert(7)).toBe(7);
    }
  });

  it('reads the stored preferences by default', () => {
    expect(resolveDisplayUnit('mi').unit).toBe('mi');
    setUnitPreferences(metric, { suppressEvent: true });
    expect(resolveDisplayUnit('mi').unit).toBe('km');
  });
});

describe('convertForDisplay / convertFromDisplay', () => {
  it('handles nullable values', () => {
    expect(convertForDisplay(null, 'mi', metric)).toBeNull();
    expect(convertForDisplay(Number.NaN, 'mi', metric)).toBeNull();
    expect(convertForDisplay(1, 'mi', metric)).toBeCloseTo(1.609344);
  });

  it('round-trips display values back to stored units', () => {
    expect(convertFromDisplay(100, 'mi', metric)).toBeCloseTo(62.137);
    expect(convertFromDisplay(68, 'C', imperial)).toBeCloseTo(20);
    expect(convertFromDisplay(250, 'psi', metric)).toBeCloseTo(36.26, 2);
    expect(convertFromDisplay(5, '%', metric)).toBe(5);
  });
});

describe('displayLimit', () => {
  it('rounds limits inward so the shown value passes validation', () => {
    // 80 psi = 551.58 kPa: show 551, which converts back under 80 psi.
    expect(displayLimit(80, 'psi', 'max', 0, metric)).toBe(551);
    expect(convertFromDisplay(551, 'psi', metric)).toBeLessThanOrEqual(80);
    expect(displayLimit(20, 'psi', 'min', 0, metric)).toBe(138);
    expect(convertFromDisplay(138, 'psi', metric)).toBeGreaterThanOrEqual(20);
    // 32 °C = 89.6 °F: show 89, not 90.
    expect(displayLimit(32, 'C', 'max', 0, imperial)).toBe(89);
    // 0.05 kWh/mi = 0.0311 kWh/km: show 0.032 at three decimals.
    expect(displayLimit(0.05, 'Wh/mi', 'min', 3, metric)).toBe(0.032);
  });

  it('keeps exact limits exact', () => {
    expect(displayLimit(80, 'psi', 'max', 0, imperial)).toBe(80);
    expect(displayLimit(3, 'Wh/mi', 'max', 3, imperial)).toBe(3);
  });
});
