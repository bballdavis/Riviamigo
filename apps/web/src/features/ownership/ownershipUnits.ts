/**
 * Distance wording for the Ownership surfaces. Miles are stored; every number
 * and label shows in the user's distance unit (Settings > Units, including a
 * Custom mix), rounded to whole units.
 */
import { convertForDisplay, convertFromDisplay, resolveDisplayUnit } from '@riviamigo/ui/lib/unitConversion';
import { formatNumber } from '@riviamigo/ui/lib/utils';

/** The distance unit label: `mi` or `km`. */
export function distanceUnit(): string {
  return resolveDisplayUnit('mi').unit ?? 'mi';
}

/** The distance unit in words for labels: `miles` or `kilometers`. */
export function distanceWord(): string {
  return distanceUnit() === 'km' ? 'kilometers' : 'miles';
}

/** A stored distance in miles, as whole display units: `12,345 mi` or `19,865 km`. */
export function formatWholeDistance(miles: number | null | undefined): string {
  const value = convertForDisplay(miles, 'mi');
  return value == null ? '-' : `${formatNumber(value, 0)} ${distanceUnit()}`;
}

/** A stored distance in miles, as the whole number an input shows; blank when there is none. */
export function milesToInput(miles: number | null | undefined): string {
  const value = convertForDisplay(miles, 'mi');
  return value == null ? '' : String(Math.round(value));
}

/** A distance typed in the display unit, converted back to miles for storage. */
export function inputToMiles(value: number): number {
  return convertFromDisplay(value, 'mi');
}

/** A price per mile, restated per display distance unit (per km when metric). */
export function usdPerDistanceUnit(usdPerMile: number | null | undefined): number | null {
  if (usdPerMile == null || !Number.isFinite(usdPerMile)) return null;
  return usdPerMile * convertFromDisplay(1, 'mi');
}

/**
 * Energy use per distance is stored as kWh/mi. It shows as kWh/km when metric:
 * energy per distance scales inversely with the distance unit, so the same
 * conversion works for kWh as for Wh.
 */
export function kwhPerMiToInput(kwhPerMi: number | null | undefined): string {
  const value = convertForDisplay(kwhPerMi, 'Wh/mi');
  return value == null ? '' : String(Math.round(value * 1000) / 1000);
}

/** Energy use typed in kWh per display distance unit, back to kWh/mi for storage. */
export function inputToKwhPerMi(value: number): number {
  return convertFromDisplay(value, 'Wh/mi');
}

export function kwhPerDistanceLabel(): string {
  return `kWh per ${distanceWord().replace(/s$/, '')}`;
}
