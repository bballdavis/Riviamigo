import {
  getUnitPreferences,
  METERS_TO_FEET,
  MILES_TO_KM,
  MPH_TO_KMH,
  PSI_TO_KPA,
  type UnitPreferences,
} from './utils';

export type UnitQuantity = 'distance' | 'speed' | 'efficiency' | 'distance_cost' | 'temperature' | 'pressure' | 'altitude';

/** How a value stored in one unit is shown under the user's unit preferences. */
export interface DisplayUnit {
  /** Unit label to show, e.g. `km`. Unknown stored units pass through unchanged. */
  unit: string | undefined;
  /** Quantity family when the stored unit is one the preferences govern. */
  quantity: UnitQuantity | null;
  /** Converts a stored value to the display unit. Every conversion is increasing, so ranges keep their order. */
  convert: (value: number) => number;
}

const identity = (value: number) => value;

type Canonical =
  | { quantity: 'distance'; metric: boolean }
  | { quantity: 'speed'; metric: boolean }
  | { quantity: 'efficiency'; metric: boolean; form: 'energy_per_distance' | 'distance_per_energy' }
  | { quantity: 'distance_cost'; metric: boolean }
  | { quantity: 'temperature'; metric: boolean }
  | { quantity: 'pressure'; metric: boolean }
  | { quantity: 'altitude'; metric: boolean };

function canonicalUnit(unit: string): Canonical | null {
  switch (unit.trim().toLowerCase().replace(/\s+/g, '')) {
    case 'mi': case 'mile': case 'miles': return { quantity: 'distance', metric: false };
    case 'km': case 'kilometers': case 'kilometres': return { quantity: 'distance', metric: true };
    case 'mph': case 'mi/h': return { quantity: 'speed', metric: false };
    case 'km/h': case 'kmh': case 'kph': return { quantity: 'speed', metric: true };
    case 'wh/mi': return { quantity: 'efficiency', metric: false, form: 'energy_per_distance' };
    case 'wh/km': return { quantity: 'efficiency', metric: true, form: 'energy_per_distance' };
    case 'mi/kwh': return { quantity: 'efficiency', metric: false, form: 'distance_per_energy' };
    case 'km/kwh': return { quantity: 'efficiency', metric: true, form: 'distance_per_energy' };
    case 'usd/mi': return { quantity: 'distance_cost', metric: false };
    case 'usd/km': return { quantity: 'distance_cost', metric: true };
    case 'f': case '°f': case 'fahrenheit': return { quantity: 'temperature', metric: false };
    case 'c': case '°c': case 'celsius': return { quantity: 'temperature', metric: true };
    case 'psi': return { quantity: 'pressure', metric: false };
    case 'kpa': return { quantity: 'pressure', metric: true };
    case 'ft': case 'feet': return { quantity: 'altitude', metric: false };
    case 'm': case 'meters': case 'metres': return { quantity: 'altitude', metric: true };
    default: return null;
  }
}

function wantsMetric(quantity: UnitQuantity, prefs: UnitPreferences): boolean {
  switch (quantity) {
    case 'distance':
    case 'distance_cost':
    case 'efficiency': return prefs.distance_unit === 'kilometers';
    case 'speed': return prefs.speed_unit === 'kmh';
    case 'temperature': return prefs.temperature_unit === 'celsius';
    case 'pressure': return prefs.pressure_unit === 'kpa';
    case 'altitude': return prefs.altitude_unit === 'meters';
  }
}

const LABELS: Record<UnitQuantity, { metric: string; imperial: string }> = {
  distance: { metric: 'km', imperial: 'mi' },
  speed: { metric: 'km/h', imperial: 'mph' },
  efficiency: { metric: 'Wh/km', imperial: 'Wh/mi' },
  distance_cost: { metric: 'USD/km', imperial: 'USD/mi' },
  temperature: { metric: '°C', imperial: '°F' },
  pressure: { metric: 'kPa', imperial: 'psi' },
  altitude: { metric: 'm', imperial: 'ft' },
};

function converter(canonical: Canonical, toMetric: boolean): (value: number) => number {
  if (canonical.metric === toMetric) return identity;
  switch (canonical.quantity) {
    case 'distance':
      return toMetric ? (value) => value * MILES_TO_KM : (value) => value / MILES_TO_KM;
    case 'speed':
      return toMetric ? (value) => value * MPH_TO_KMH : (value) => value / MPH_TO_KMH;
    case 'distance_cost':
      return toMetric ? (value) => value / MILES_TO_KM : (value) => value * MILES_TO_KM;
    case 'efficiency':
      // Energy per distance scales inversely with the distance unit; distance per energy directly.
      if (canonical.form === 'energy_per_distance') {
        return toMetric ? (value) => value / MILES_TO_KM : (value) => value * MILES_TO_KM;
      }
      return toMetric ? (value) => value * MILES_TO_KM : (value) => value / MILES_TO_KM;
    case 'temperature':
      return toMetric ? (value) => (value - 32) * 5 / 9 : (value) => value * 9 / 5 + 32;
    case 'pressure':
      return toMetric ? (value) => value * PSI_TO_KPA : (value) => value / PSI_TO_KPA;
    case 'altitude':
      return toMetric ? (value) => value / METERS_TO_FEET : (value) => value * METERS_TO_FEET;
  }
}

/**
 * Resolves how a value stored in `storedUnit` is displayed under the user's
 * unit preferences (Settings > Units, including a Custom mix). Efficiency keeps
 * its stored form (Wh/mi stays energy per distance) and only swaps the distance
 * unit, so chart axes and fixed ranges never flip direction.
 */
export function resolveDisplayUnit(
  storedUnit: string | null | undefined,
  prefs: UnitPreferences = getUnitPreferences(),
): DisplayUnit {
  if (!storedUnit) return { unit: storedUnit ?? undefined, quantity: null, convert: identity };
  const canonical = canonicalUnit(storedUnit);
  if (!canonical) return { unit: storedUnit, quantity: null, convert: identity };
  const toMetric = wantsMetric(canonical.quantity, prefs);
  const labels = LABELS[canonical.quantity];
  const unit = canonical.quantity === 'efficiency' && canonical.form === 'distance_per_energy'
    ? (toMetric ? 'km/kWh' : 'mi/kWh')
    : toMetric ? labels.metric : labels.imperial;
  return { unit, quantity: canonical.quantity, convert: converter(canonical, toMetric) };
}

/** Converts a nullable stored value; non-finite values become null. */
export function convertForDisplay(
  value: number | null | undefined,
  storedUnit: string | null | undefined,
  prefs?: UnitPreferences,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return resolveDisplayUnit(storedUnit, prefs).convert(value);
}

/** Converts a value typed in the display unit back to the stored unit (for inputs). */
export function convertFromDisplay(
  value: number,
  storedUnit: string,
  prefs: UnitPreferences = getUnitPreferences(),
): number {
  const display = resolveDisplayUnit(storedUnit, prefs);
  if (display.quantity === null) return value;
  // Every conversion is affine and increasing: invert it from two samples.
  const offset = display.convert(0);
  const scale = display.convert(1) - offset;
  return (value - offset) / scale;
}

/**
 * A validation limit stored in `storedUnit`, shown in the display unit and
 * rounded inward (a minimum up, a maximum down) so the value shown is one the
 * validator accepts.
 */
export function displayLimit(
  storedValue: number,
  storedUnit: string,
  bound: 'min' | 'max',
  decimals = 0,
  prefs?: UnitPreferences,
): number {
  const scale = 10 ** decimals;
  const value = resolveDisplayUnit(storedUnit, prefs).convert(storedValue) * scale;
  // Absorb floating error so an exact limit (e.g. 80 psi in imperial) stays exact.
  const nudged = Math.round(value * 1e6) / 1e6;
  return (bound === 'min' ? Math.ceil(nudged) : Math.floor(nudged)) / scale;
}
